#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$SCRIPT_DIR/release-state.sh"

public_key=${1:?missing restricted deployment public key}
[[ $EUID == 0 && $public_key =~ ^ssh-ed25519\ [A-Za-z0-9+/]+={0,2}$ ]] || { echo "invalid release gate installer arguments" >&2; exit 64; }
floor=0323eebb10303c697a15f892922e4de15f31ddb5
gate_dir="$STATE_DIR/release-gate"
key_file=/root/.ssh/authorized_keys

exec 9>"$LOCK_FILE"
flock -n 9 || { echo "another deployment is in progress" >&2; exit 75; }
read_state
git -C "$LAST_GOOD_RELEASE" merge-base --is-ancestor "$floor" "$LAST_GOOD_SHA"
[[ -f $key_file && ! -L $key_file ]]
entry="restrict,command=\"$gate_dir/production-release-gate.sh\" $public_key"
if ! grep -Fxq "$entry" "$key_file" && grep -Fq "${public_key#ssh-ed25519 }" "$key_file"; then
  echo "deployment key already exists with other permissions" >&2
  exit 65
fi

if [[ -e $RELEASE_FLOOR_FILE ]]; then
  [[ $(cat "$RELEASE_FLOOR_FILE") == "$floor" ]] || { echo "existing release floor differs" >&2; exit 65; }
else
  printf '%s\n' "$floor" > "$RELEASE_FLOOR_FILE"
fi
install -d -m 700 "$gate_dir"
for name in production-release-gate.sh release-state.sh; do
  install -m 700 "$SCRIPT_DIR/$name" "$gate_dir/$name.new"
  mv -f "$gate_dir/$name.new" "$gate_dir/$name"
done
if ! grep -Fxq "$entry" "$key_file"; then
  replacement=$(mktemp /root/.ssh/.canvas-release-keys.XXXXXX)
  trap 'rm -f "$replacement"' EXIT
  cat "$key_file" > "$replacement"
  printf '\n%s\n' "$entry" >> "$replacement"
  mv -f "$replacement" "$key_file"
fi
printf 'restricted release gate installed at floor %s\n' "$floor"
