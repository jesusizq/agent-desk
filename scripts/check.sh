#!/usr/bin/env bash
# Strict type checks: Node code, the page (JSDoc), the VS Code extension. Run by `npm run check`, which puts tsc on PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=scripts/passed-lib.sh
source scripts/passed-lib.sh

types() { tsc -p tsconfig.json && tsc -p tsconfig.web.json && tsc -p adapters/vscode/tsconfig.json --noEmit; }

# With arguments it is not the check a push asks for.
[ "$#" -eq 0 ] || { echo "npm run check takes no arguments: $*" >&2; exit 2; }
passed_run check types
