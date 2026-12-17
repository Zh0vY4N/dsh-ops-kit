#!/usr/bin/env bash
# 共用自检入口，避免两个版本漏掉不同的检查。
set -eu
exec "${NODE_BIN:-node}" "$(dirname "$0")/selfcheck.mjs" "$@"
