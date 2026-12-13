#!/bin/bash
set -euo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
CHART_DIR="$REPO_ROOT/helm/game-platform"

if [[ -f "$REPO_ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$REPO_ROOT/.env"
  set +a
fi

NAMESPACE=${NAMESPACE:-${1:-games}}
RELEASE_NAME=${RELEASE_NAME:-${2:-game-platform}}
IMAGE_REPOSITORY=${IMAGE_REPOSITORY:-}
IMAGE_TAG=${IMAGE_TAG:-latest}

HELM_ARGS=()
if [[ -n "$IMAGE_REPOSITORY" ]]; then
  HELM_ARGS+=(--set "image.repository=${IMAGE_REPOSITORY}")
fi
HELM_ARGS+=(--set "image.tag=${IMAGE_TAG}")

echo "Deploying to namespace: ${NAMESPACE}"

helm upgrade --install "${RELEASE_NAME}" "${CHART_DIR}" \
  --namespace "${NAMESPACE}" \
  --create-namespace \
  --wait \
  --timeout 5m \
  "${HELM_ARGS[@]}"

echo "Deployment complete!"
echo "Check status: kubectl get pods -n ${NAMESPACE}"