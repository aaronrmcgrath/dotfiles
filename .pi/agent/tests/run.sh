#!/usr/bin/env bash
# Runs every pi-agent test file. Node 24's `node --test <dir>` does not expand dirs, so pass the glob explicitly.
set -euo pipefail
cd "$(dirname "$0")"
exec node --test *.test.mjs "$@"
