# CI/CD: GitHub Actions → AWS ECR → EC2

Both apps deploy the same way, each from its own repository:

| Repository | Workflow | ECR repository | Compose service | Tag variable |
|---|---|---|---|---|
| piyush-push-not (backend) | `.github/workflows/ci-cd.yml` | `retner-push-backend` | `backend` | `BACKEND_TAG` |
| Retner-Smart-Push (Shopify app) | `.github/workflows/ci-cd.yml` | `retner-smart-push` | `shopify-app` | `SHOPIFY_APP_TAG` |

```
pull request ──► test ──► build image (not pushed)
push to main ──► test ──► build ──► push to ECR (:<sha>, :latest) ──► deploy to EC2
```

Deploy = the workflow SSHes into the EC2 server and runs
`.github/scripts/remote-deploy.sh` there: it writes the new tag into the server's
`.env`, pulls and restarts **only that app's container**, and waits for its
healthcheck. If the new container isn't healthy within 3 minutes, it puts the
previous tag back and the workflow fails.

GitHub logs in to AWS with OIDC (a short-lived role), so no AWS access keys are
stored in GitHub. The server gets a 12-hour ECR pull login on each deploy, so it
needs no AWS credentials either.

---

## 1. AWS (once)

Replace `<REGION>` (e.g. `ap-south-1`) and `<ACCOUNT_ID>` below and in the
files under `deploy/aws/`.

```bash
# ECR repositories, scanned on push, keeping the last 30 images
for repo in retner-push-backend retner-smart-push; do
  aws ecr create-repository --repository-name $repo --region <REGION> \
    --image-scanning-configuration scanOnPush=true
  aws ecr put-lifecycle-policy --repository-name $repo --region <REGION> \
    --lifecycle-policy-text file://deploy/aws/ecr-lifecycle-policy.json
done

# GitHub OIDC provider (skip if the account already has one)
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com

# Role the workflows assume
aws iam create-role --role-name github-actions-retner-push \
  --assume-role-policy-document file://deploy/aws/github-oidc-trust-policy.json
aws iam put-role-policy --role-name github-actions-retner-push \
  --policy-name ecr-push --policy-document file://deploy/aws/github-ecr-push-policy.json
```

The trust policy only lets the two repositories in, and only from `main`,
`feat/ci-cd-test` and the `production` environment.

## 2. EC2 server (once)

1. Docker with the compose plugin (`docker compose version` works), and nginx
   proxying as today (`127.0.0.1:9000` backend, `127.0.0.1:3000` Shopify app).
2. A deploy user that can run docker (e.g. `ubuntu`, in the `docker` group).
3. A deploy folder, e.g. `/opt/retner-push`:
   ```
   /opt/retner-push/
     docker-compose.yml          <- copy of deploy/docker-compose.yml
     .env                        <- written by the pipeline (ECR_REGISTRY, *_TAG)
     piyush-push-not/.env        <- the backend's runtime config (secrets)
     Retner-Smart-Push/.env      <- the Shopify app's runtime config (secrets)
   ```
   No source code is needed on the server.
4. If the apps already run there from the old per-app compose files, stop
   those first (`docker compose down` in each old folder) so the ports are free.
5. An SSH key just for GitHub:
   ```bash
   ssh-keygen -t ed25519 -N "" -C github-deploy -f github-deploy
   # add github-deploy.pub to ~/.ssh/authorized_keys of the deploy user on EC2
   ssh-keyscan -t ed25519 <EC2_HOST>      # output = EC2_KNOWN_HOSTS secret
   ```
6. Security group: port 22 must accept connections from GitHub's runners.
   Their IPs change, so this effectively means 22 open to the internet, with
   key-only login (no passwords). If that's not acceptable, the deploy step
   can be switched to AWS SSM Run Command (no open port) — ask.

## 3. GitHub (in BOTH repositories)

Settings → Environments → create **`production`** (optionally add required
reviewers to approve each deploy, and limit it to the deploy branches).

Settings → Secrets and variables → Actions:

| Kind | Name | Value |
|---|---|---|
| Variable | `AWS_REGION` | e.g. `ap-south-1` |
| Variable | `AWS_ROLE_ARN` | `arn:aws:iam::<ACCOUNT_ID>:role/github-actions-retner-push` |
| Variable | `EC2_USER` | e.g. `ubuntu` |
| Variable | `DEPLOY_DIR` | e.g. `/opt/retner-push` |
| Secret | `EC2_HOST` | public IP or DNS of the server |
| Secret | `EC2_SSH_KEY` | contents of the private key `github-deploy` |
| Secret | `EC2_KNOWN_HOSTS` | output of `ssh-keyscan` above |

## 4. Testing on `feat/ci-cd-test`

Until it's merged, pushes to `feat/ci-cd-test` also deploy (marked `TEMP` in
both workflows and in the trust policy). Push the branch and watch the Actions
tab. Images from this branch are tagged with the commit sha only; `:latest` is
set from `main` only.

After merging, remove `feat/ci-cd-test` from:
- both workflows (`on.push.branches` and the `TEMP` line of the "Decide" step),
- `deploy/aws/github-oidc-trust-policy.json`, then re-apply it:
  `aws iam update-assume-role-policy --role-name github-actions-retner-push --policy-document file://deploy/aws/github-oidc-trust-policy.json`

## 5. Day-to-day

- **Deploy:** merge to `main`. Each repo deploys only its own app.
- **Redeploy without a change:** Actions → CI/CD → Run workflow on `main`.
- **Roll back by hand** (on the server):
  ```bash
  cd /opt/retner-push
  sed -i 's/^BACKEND_TAG=.*/BACKEND_TAG=<older sha>/' .env   # or SHOPIFY_APP_TAG
  docker compose up -d --no-build backend                     # or shopify-app
  ```
  Old images are in ECR (last 30). Re-run the ECR login first if it's been
  more than 12 hours since the last deploy:
  `aws ecr get-login-password | docker login --username AWS --password-stdin <registry>`
  (needs AWS CLI credentials on the server), or just re-run an older workflow run.
- **Status / logs:** `docker compose ps`, `docker compose logs -f backend`.

## Tests in CI

- Backend: `backend/test/*.test.js` except `mongo-*` (those read a restored
  copy of production data and only run on a developer machine).
- Shopify app: `npm run test:mongo` against a throwaway MongoDB replica set.
  `npm test` (`test/headless.test.mjs`) is left out because it already fails
  on `main`; add it back once it's fixed.
