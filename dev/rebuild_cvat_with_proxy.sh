#!/usr/bin/env bash
set -euo pipefail

# Usage:
#   ./dev/rebuild_cvat_with_proxy.sh
#   PROXY_URL=http://192.168.22.3:8080 CVAT_HOST=192.168.23.228 ./dev/rebuild_cvat_with_proxy.sh

PROXY_URL="${PROXY_URL:-http://192.168.22.3:8080}"
CVAT_HOST="${CVAT_HOST:-192.168.23.228}"
NO_PROXY_VALUE="${NO_PROXY_VALUE:-localhost,127.0.0.1,host.docker.internal}"

export HTTP_PROXY="$PROXY_URL"
export HTTPS_PROXY="$PROXY_URL"
export http_proxy="$PROXY_URL"
export https_proxy="$PROXY_URL"
export no_proxy="$NO_PROXY_VALUE"
export NO_PROXY="$NO_PROXY_VALUE"
export CVAT_HOST="$CVAT_HOST"

COMPOSE_FILES=(
  -f docker-compose.yml
  -f docker-compose.dev.yml
  -f components/serverless/docker-compose.serverless.yml
  -f docker-compose.override.yml
)

echo "[1/2] Building CVAT images..."
sudo -E docker compose "${COMPOSE_FILES[@]}" build \
  --build-arg http_proxy="$http_proxy" \
  --build-arg https_proxy="$https_proxy" \
  --build-arg HTTP_PROXY="$HTTP_PROXY" \
  --build-arg HTTPS_PROXY="$HTTPS_PROXY" \
  --build-arg no_proxy="$no_proxy" \
  --build-arg NO_PROXY="$NO_PROXY"

echo "[2/2] Starting services..."
# By default, start services without proxy variables to mimic running "up" in a clean terminal.
# Set CLEAN_ENV_FOR_UP=0 if you want to keep the current environment for the up step.
if [[ "${CLEAN_ENV_FOR_UP:-1}" == "1" ]]; then
  sudo CVAT_HOST="$CVAT_HOST" docker compose "${COMPOSE_FILES[@]}" up -d
else
  sudo -E docker compose "${COMPOSE_FILES[@]}" up -d
fi

echo "Done. CVAT rebuilt and started."
