# CI/CD: GitHub Actions → AWS ECR → EC2 (test server)

Each repository has `.github/workflows/ci-cd.yml` ("Build and Deploy (Test)"):

| Repository | ECR repository | Compose service | Tag variable in server `.env` |
|---|---|---|---|
| piyush-push-not (backend) | `retner/push-backend` | `backend` | `BACKEND_TAG` |
| Retner-Smart-Push (Shopify app) | `retner/smart-push` | `shopify-app` (+ `shopify-cron`) | `SHOPIFY_APP_TAG` |

On a push to `feat/ci-cd-test`:

1. **build** – builds the image and pushes it to ECR as `:<commit sha>`.
2. **deploy** – SSHes into the server, logs Docker in to ECR, writes the tag into
   the server's `.env`, then pulls and restarts **only that app's container**.
3. **notify** – posts the result to Slack.

Registry, region, repository and server folder are set in the `env:` block at
the top of each workflow.

## AWS (once)

```bash
for repo in retner/push-backend retner/smart-push; do
  aws ecr create-repository --repository-name $repo --region ap-south-1 \
    --image-scanning-configuration scanOnPush=true
  aws ecr put-lifecycle-policy --repository-name $repo --region ap-south-1 \
    --lifecycle-policy-text file://deploy/aws/ecr-lifecycle-policy.json
done
```

- The IAM user behind `AWS_ACCESS_KEY_ID` needs push rights on both
  repositories: `deploy/aws/github-ecr-push-policy.json`.
- The **server** runs `aws ecr get-login-password` itself, so its AWS CLI needs
  ECR pull rights (an instance role with `AmazonEC2ContainerRegistryReadOnly`).

## Server (once)

```
/home/ubuntu/apps/push-notification/
  docker-compose.yml          <- copy of deploy/docker-compose.yml
  .env                        <- written by the workflows (ECR_REGISTRY, *_TAG)
  piyush-push-not/.env        <- backend runtime config
  Retner-Smart-Push/.env      <- Shopify app runtime config
```

No source code is needed there. Stop any older stack that uses ports 9000 /
3000 first (`docker compose down` in its folder). nginx keeps proxying to
`127.0.0.1:9000` (backend) and `127.0.0.1:3000` (Shopify app).

## GitHub secrets (in BOTH repositories)

| Secret | Value |
|---|---|
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | IAM user with the push policy |
| `SERVER_HOST_test` | test server IP / DNS |
| `SERVER_SSH_KEY` | private key of the server's `ubuntu` user |
| `SLACK_WEBHOOK_URL` | Slack incoming webhook |

## Day-to-day

- **Status / logs** (in the server folder): `sudo docker compose ps`,
  `sudo docker compose logs -f backend`.
- **Roll back:** set the older sha in `.env` and restart the one service:
  ```bash
  sudo sed -i 's/^BACKEND_TAG=.*/BACKEND_TAG=<older sha>/' .env   # or SHOPIFY_APP_TAG
  sudo docker compose up -d --no-build backend                     # or shopify-app
  ```
  ECR keeps the last 30 images per repository.
