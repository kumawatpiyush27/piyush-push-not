#!/usr/bin/env bash
# Runs ON THE EC2 SERVER, piped over SSH by .github/workflows/ci-cd.yml:
#   ssh host 'bash -s -- <dir> <service> <tag-var> <tag> <registry>' < remote-deploy.sh
#
# Points one service of the stack at a new image tag, starts it, and waits for
# its healthcheck. If it doesn't turn healthy, the previous tag is put back.
# The tag is kept in <dir>/.env, so a manual `docker compose up -d` later
# starts the same versions the pipeline deployed.
set -euo pipefail

DIR=$1        # e.g. /opt/retner-push (holds docker-compose.yml and .env)
SERVICE=$2    # backend | shopify-app
TAG_VAR=$3    # BACKEND_TAG | SHOPIFY_APP_TAG
TAG=$4        # git sha
REGISTRY=$5   # <account>.dkr.ecr.<region>.amazonaws.com
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-180}

cd "$DIR"
touch .env

set_var() { # set_var NAME VALUE  -> replaces or appends NAME=VALUE in .env
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi
}

PREVIOUS=$(grep "^$TAG_VAR=" .env | cut -d= -f2- || true)
set_var ECR_REGISTRY "$REGISTRY"
set_var "$TAG_VAR" "$TAG"

echo "==> $SERVICE: ${PREVIOUS:-<none>} -> $TAG"
docker compose pull "$SERVICE"
docker compose up -d --no-build "$SERVICE"

wait_healthy() {
  local id status waited=0
  id=$(docker compose ps -q "$SERVICE")
  while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
    # "<container state> <health or none>", e.g. "running healthy", "restarting starting"
    status=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id" 2>/dev/null || echo "missing none")
    case "$status" in
      "running healthy"|"running none") echo "==> $SERVICE is up ($status)"; return 0 ;;
      "running unhealthy"|exited*|dead*|restarting*|missing*) echo "==> $SERVICE failed ($status)"; return 1 ;;
    esac
    sleep 5; waited=$((waited + 5))
  done
  echo "==> $SERVICE not healthy after ${HEALTH_TIMEOUT}s"; return 1
}

if wait_healthy; then
  # Free disk: drop images not used by a container and older than a week
  # (recent ones stay for quick rollbacks; anything missing is re-pulled from ECR).
  docker image prune -af --filter "until=168h" >/dev/null || true
  echo "==> deployed $SERVICE:$TAG"
  exit 0
fi

echo "==> last logs of $SERVICE:"
docker compose logs --tail=50 "$SERVICE" || true

if [ -n "$PREVIOUS" ]; then
  echo "==> rolling back $SERVICE to $PREVIOUS"
  set_var "$TAG_VAR" "$PREVIOUS"
  docker compose up -d --no-build "$SERVICE"
  wait_healthy || echo "==> rollback is not healthy either, check the server"
fi
exit 1
