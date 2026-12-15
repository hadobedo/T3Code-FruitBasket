#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${TMPDIR:?Set TMPDIR to a disk-backed scratch directory}"
export RNPS5=${RNPS5:-"$TMPDIR/rnps5"}
source_dir=${T3_SOURCE:-"$RNPS5/src/t3code"}
revision=$(cat upstream.rev)
if [[ ! -d "$source_dir/.git" ]]; then
  git init -q "$source_dir"
  git -C "$source_dir" fetch --depth=1 https://github.com/pingdotgg/t3code.git "$revision"
  git -C "$source_dir" checkout --detach FETCH_HEAD
fi
[[ $(git -C "$source_dir" rev-parse HEAD) == "$revision" ]] || { echo "Use a fresh T3_SOURCE for $revision" >&2; exit 1; }
mkdir -p "$RNPS5/mobile-deps"
cp mobile-deps/package*.json "$RNPS5/mobile-deps/"
npm ci --prefix "$RNPS5/mobile-deps" --ignore-scripts --no-audit --no-fund
