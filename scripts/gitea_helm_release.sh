#!/bin/bash
set -euo pipefail

# Gitea Helm Release Script for Chezombor-Game-Service
# Packages ./helm/game-platform, pushes it to a Helm OCI registry (Gitea by
# default), and creates a helm-* git tag on origin.
# Git stays on GitHub; only the chart is published to the registry.
# Optional env vars: DOCKER_REGISTRY (default gitea.chezombor.com), DOCKER_USERNAME,
# DOCKER_PASSWORD, HELM_REGISTRY_USERNAME, HELM_REGISTRY_PASSWORD, HELM_OCI_NAMESPACE.
# Namespace defaults to HELM_OCI_NAMESPACE, then DOCKER_USERNAME.
# If no password is provided, the script assumes you already ran `helm registry login`.
# Usage: ./gitea_helm_release.sh [--overwrite]

log() {
  echo "[$(date -u +"%Y-%m-%d %H:%M:%S UTC")] $*"
}

error() {
  log "ERROR: $*" >&2
  exit 1
}

OVERWRITE=false
if [[ "${1:-}" == "--overwrite" ]]; then
  OVERWRITE=true
  log "Overwrite mode enabled: will delete and recreate the existing helm git tag"
  log "NOTE: whether the registry accepts a re-push of the same chart version depends on the registry"
fi

log "Validating environment..."

command -v helm >/dev/null 2>&1 || error "helm is not installed or not on PATH"
command -v node >/dev/null 2>&1 || error "node is not installed or not on PATH"

REPO_ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || error "Not a git repository"
APP_DIR="$REPO_ROOT/game-platform"
CHART_DIR="$REPO_ROOT/helm/game-platform"

[[ -f "$APP_DIR/package.json" ]] || error "game-platform/package.json not found. Are you inside the Chezombor-Game-Service repo?"
[[ -f "$CHART_DIR/Chart.yaml" ]] || error "helm/game-platform/Chart.yaml not found"

if ! git remote get-url origin &>/dev/null; then
  error "Git remote 'origin' not configured."
fi

if [[ -f "$REPO_ROOT/.env" ]]; then
  log "Loading environment variables from .env..."
  set -a
  source "$REPO_ROOT/.env"
  set +a
elif [[ -f "../.env" ]]; then
  log "Loading environment variables from ../.env..."
  set -a
  source ../.env
  set +a
else
  log "No .env file found; using environment from shell."
fi

: "${DOCKER_REGISTRY:=gitea.chezombor.com}"
REGISTRY_HOST="$DOCKER_REGISTRY"
OCI_NAMESPACE="${HELM_OCI_NAMESPACE:-${DOCKER_USERNAME:-}}"

[[ -n "$OCI_NAMESPACE" ]] || error "Could not determine OCI namespace. Set HELM_OCI_NAMESPACE or DOCKER_USERNAME in .env or the shell."

if [[ -n "$(git status --porcelain)" ]]; then
  error "Git working tree is not clean. Commit or stash changes first."
fi

log "Reading app version from game-platform/package.json..."
APP_VERSION=$(node -p "require('$APP_DIR/package.json').version")

[[ -n "$APP_VERSION" ]] || error "Failed to read app version from game-platform/package.json"

if [[ ! "$APP_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9._-]+)?$ ]]; then
  error "App version must follow x.y.z or x.y.z-prerelease format. Got: $APP_VERSION"
fi

CHART_NAME=$(helm show chart "$CHART_DIR" | awk '/^name:/{print $2}')
DATE_PART=$(date -u +"%y.%m.%d")
CHART_VERSION="${DATE_PART}-helm"
HELM_TAG="$CHART_VERSION"
OCI_REPO_BASE="oci://$REGISTRY_HOST/$OCI_NAMESPACE"

log "Chart: $CHART_NAME"
log "Chart version: $CHART_VERSION"
log "App version: $APP_VERSION"
log "OCI repo: $OCI_REPO_BASE"

log "Checking git tag state..."
git fetch --tags origin
if git rev-parse -q --verify "refs/tags/${HELM_TAG}" >/dev/null; then
  if [[ "$OVERWRITE" == "true" ]]; then
    log "Tag ${HELM_TAG} exists. Deleting local and remote tags..."
    git tag -d "$HELM_TAG" || true
    git push origin ":refs/tags/${HELM_TAG}" 2>/dev/null || true
  else
    error "Tag ${HELM_TAG} already exists. Use --overwrite to recreate the git tag."
  fi
fi

if [[ -n "${HELM_REGISTRY_PASSWORD:-}" ]]; then
  REGISTRY_USERNAME="${HELM_REGISTRY_USERNAME:-${DOCKER_USERNAME:-$OCI_NAMESPACE}}"
  log "Logging into Helm OCI registry with HELM_REGISTRY_PASSWORD..."
  echo "$HELM_REGISTRY_PASSWORD" | helm registry login "$REGISTRY_HOST" -u "$REGISTRY_USERNAME" --password-stdin
elif [[ -n "${DOCKER_PASSWORD:-}" ]]; then
  REGISTRY_USERNAME="${DOCKER_USERNAME:-$OCI_NAMESPACE}"
  log "Logging into Helm OCI registry with DOCKER_PASSWORD..."
  echo "$DOCKER_PASSWORD" | helm registry login "$REGISTRY_HOST" -u "$REGISTRY_USERNAME" --password-stdin
else
  log "No registry password provided; assuming existing Helm registry login for $REGISTRY_HOST"
fi

log "Checking whether chart version already exists in OCI..."
if helm show chart "$OCI_REPO_BASE/$CHART_NAME" --version "$CHART_VERSION" >/dev/null 2>&1; then
  if [[ "$OVERWRITE" != "true" ]]; then
    error "Chart $CHART_NAME version $CHART_VERSION already exists at $OCI_REPO_BASE. Use --overwrite to re-push (the registry may still reject a duplicate version)."
  fi
fi

log "Linting Helm chart..."
helm lint "$CHART_DIR"

ARTIFACT_DIR=$(mktemp -d)
trap 'rm -rf "$ARTIFACT_DIR"' EXIT

log "Packaging Helm chart..."
helm package "$CHART_DIR" --version "$CHART_VERSION" --app-version "$APP_VERSION" --destination "$ARTIFACT_DIR"

log "Pushing Helm chart..."
# `helm push` has no --overwrite flag; duplicate versions are rejected (or
# overwritten) by the registry itself, so a plain push is the only option.
helm push "$ARTIFACT_DIR/${CHART_NAME}-${CHART_VERSION}.tgz" "$OCI_REPO_BASE"

log "Creating and pushing helm git tag..."
git -C "$REPO_ROOT" tag -a "$HELM_TAG" -m "Helm release $CHART_VERSION"
git -C "$REPO_ROOT" push origin "$HELM_TAG"

log "================================"
log "Helm release completed successfully!"
log "================================"
log "Chart: $CHART_NAME"
log "Version: $CHART_VERSION"
log "OCI: $OCI_REPO_BASE/$CHART_NAME"
log "Git tag: $HELM_TAG (pushed to origin)"
