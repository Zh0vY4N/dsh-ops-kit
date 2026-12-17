#!/usr/bin/env bash
# Bash 与 PowerShell 使用相同的文件清单、隐私检查和副本核对逻辑。
set -eu
exec "${NODE_BIN:-node}" "$(dirname "$0")/sync-skill.mjs" "$@"
