#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

GATE_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$GATE_DIR/release-state.sh"

fail() {
  echo "$1" >&2
  exit 65
}

[[ ${SSH_ORIGINAL_COMMAND:-} =~ ^(check|deploy)\ ([0-9a-f]{40})$ ]] || fail "unsupported release command"
operation=${BASH_REMATCH[1]}
target=${BASH_REMATCH[2]}

[[ -d $STATE_DIR && -d $APP_DIR/releases ]] || fail "release directories are missing"
exec 8>"$STATE_DIR/infinite-canvas-release-gate.lock"
flock -n 8 || fail "another release is in progress"

read_state || fail "no valid current release"
require_release_floor "$LAST_GOOD_RELEASE" "$LAST_GOOD_SHA" || fail "current release is below the release floor"
if [[ $operation == check ]]; then
  require_release_floor "$LAST_GOOD_RELEASE" "$target" || fail "requested commit is below the release floor or unknown"
  printf 'release check accepted %s\n' "$target"
  exit
fi

work=$(mktemp -d "$APP_DIR/releases/.incoming.XXXXXX")
trap 'rm -rf "$work"' EXIT
IFS= read -r registry_username && [[ $registry_username =~ ^[A-Za-z0-9_-]+(\[bot\])?$ ]] || fail "registry username is invalid"
IFS= read -r registry_token && [[ -n $registry_token ]] || fail "registry credential is missing"
git init -q "$work/release"
GIT_TERMINAL_PROMPT=0 git -C "$work/release" fetch -q --no-tags https://github.com/dijia1/infinite-canvas.git refs/heads/main
[[ $(git -C "$work/release" rev-parse FETCH_HEAD) == "$target" ]] || fail "requested commit is not the current main"
require_release_floor "$work/release" "$target" || fail "requested commit is below the release floor"
git -C "$work/release" checkout -q --detach "$target"

release="$APP_DIR/releases/$target"
image="$IMAGE_REPOSITORY:sha-$target"
if [[ -e $release ]]; then
  valid_release "$target" "$image" "$release" || fail "existing release directory is invalid"
else
  mv "$work/release" "$release"
fi

export DOCKER_CONFIG="$work/docker"
mkdir "$DOCKER_CONFIG"
printf '%s\n' "$registry_token" | docker login ghcr.io --username "$registry_username" --password-stdin
unset registry_token
"$release/scripts/deploy-production.sh" "$target" "$image" "$release"
