#!/bin/sh
set -eu

dir=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$dir"

raw=$(sed -n 's/^version *= *"\(.*\)"/\1/p' src/Cargo.toml | head -n1)

case "$raw" in
  *-*)
    sha=$(git rev-parse --short=7 HEAD 2>/dev/null || true)
    if [ -n "$sha" ]; then
      raw="${raw}+${sha}"
    fi
    ;;
esac

printf '%s\n' "$raw"
