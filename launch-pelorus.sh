#!/bin/sh
set -eu

REPOSITORY_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$REPOSITORY_ROOT"

if [ ! -d node_modules ]; then
  pnpm install --frozen-lockfile
fi

exec pnpm dev
