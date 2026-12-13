#!/bin/bash
set -euo pipefail

# Gitea Release Script for Chezombor-Game-Service
# Builds the game-platform Docker image with docker compose (app lives in
# ./game-platform), pushes versioned + latest tags to the container registry
# (Gitea by default), and tags the release on the git remote.
# Git stays on GitHub; only images are published to the registry.
# Optional env vars (from .env or shell): DOCKER_REGISTRY (default
# gitea.chezombor.com), DOCKER_USERNAME (required), DOCKER_PASSWORD.
# These match the variables docker-compose.yml interpolates, so the built
# image tags and the pushed names always agree.
# If DOCKER_PASSWORD is not set, the script assumes you already ran `docker login`.
# Usage: ./gitea_release.sh [--overwrite]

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
  log "Overwrite mode enabled: will delete existing release tag if it exists"
fi

# Validate environment
log "Validating environment..."

REPO_ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || error "Not a git repository"
APP_DIR="$REPO_ROOT/game-platform"

[[ -f "$APP_DIR/package.json" ]] || error "game-platform/package.json not found. Are you inside the Chezombor-Game-Service repo?"
[[ -f "$APP_DIR/docker-compose.yml" ]] || error "game-platform/docker-compose.yml not found"
command -v docker >/dev/null 2>&1 || error "docker is not installed or not on PATH"
command -v node >/dev/null 2>&1 || error "node is not installed or not on PATH"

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
export DOCKER_REGISTRY

if [[ -z "${DOCKER_USERNAME:-}" ]]; then
  error "Required environment variable DOCKER_USERNAME is not set (.env or shell)"
fi
export DOCKER_USERNAME

# Read version from game-platform/package.json
log "Reading version from game-platform/package.json..."
VERSION_TAG=$(node -p "require('$APP_DIR/package.json').version")

if [[ -z "$VERSION_TAG" ]]; then
  error "Failed to read version from game-platform/package.json"
fi

log "Version: $VERSION_TAG"

# Validate semantic version format
if [[ ! "$VERSION_TAG" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9._-]+)?$ ]]; then
  error "Version must follow x.y.z or x.y.z-prerelease format. Got: $VERSION_TAG"
fi

# Check git working tree
log "Checking git working tree..."
if [[ -n "$(git status --porcelain)" ]]; then
  error "Git working tree is not clean. Commit or stash changes first."
fi

# Fetch tags from git remote
log "Fetching tags from origin..."
git fetch --tags origin

# Check if tag exists
if git rev-parse -q --verify "refs/tags/${VERSION_TAG}" >/dev/null; then
  if [[ "$OVERWRITE" == "true" ]]; then
    log "Tag ${VERSION_TAG} exists. Deleting local and remote tags..."
    git tag -d "$VERSION_TAG" || true
    git push origin ":refs/tags/${VERSION_TAG}" 2>/dev/null || true
    log "Existing tag deleted"
  else
    error "Tag ${VERSION_TAG} already exists. Bump game-platform/package.json version or use --overwrite."
  fi
fi

if [[ -n "${DOCKER_PASSWORD:-}" ]]; then
  log "Logging into ${DOCKER_REGISTRY} with DOCKER_PASSWORD..."
  echo "$DOCKER_PASSWORD" | docker login "$DOCKER_REGISTRY" -u "$DOCKER_USERNAME" --password-stdin
else
  log "No DOCKER_PASSWORD provided; assuming existing docker login for $DOCKER_REGISTRY"
fi

export VERSION_TAG

IMAGE_VERSION="${DOCKER_REGISTRY}/${DOCKER_USERNAME}/game-platform:${VERSION_TAG}"
IMAGE_LATEST="${DOCKER_REGISTRY}/${DOCKER_USERNAME}/game-platform:latest"

# Build Docker image (compose build tags produce the versioned and latest names)
log "Building Docker image..."
docker compose -f "$APP_DIR/docker-compose.yml" --project-directory "$APP_DIR" build game-platform

# Push versioned image first
log "Pushing versioned Docker image..."
docker push "$IMAGE_VERSION"

# Update and push latest tag after the versioned tag succeeds
log "Updating latest Docker image tag..."
docker tag "$IMAGE_VERSION" "$IMAGE_LATEST"

log "Pushing latest Docker image..."
docker push "$IMAGE_LATEST"

log "Successfully pushed images:"
log "  - ${IMAGE_VERSION}"
log "  - ${IMAGE_LATEST}"

# Create and push git tag
log "Creating git tag..."
git -C "$REPO_ROOT" tag -a "$VERSION_TAG" -m "Release $VERSION_TAG"

log "Pushing tag to origin..."
git -C "$REPO_ROOT" push origin "$VERSION_TAG"

# Summary
log "================================"
log "Release completed successfully!"
log "================================"
log "Project: game-platform"
log "Version: $VERSION_TAG"
log "Images:"
log "  - ${IMAGE_VERSION}"
log "  - ${IMAGE_LATEST}"
log "Git tag: $VERSION_TAG (pushed to origin)"
log ""
log "Deploy with:"
log "  docker pull ${IMAGE_VERSION}"
