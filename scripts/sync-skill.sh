#!/usr/bin/env bash
# 把本 kit 同步到某个 skills 目录，或只校验是否一致 —— 治「双源漂移」。
#
# 用法：
#   bash scripts/sync-skill.sh                     # 同步到 <repo>/.claude/skills/dsh-ops-kit
#   bash scripts/sync-skill.sh --check             # 只比对，不一致非 0 退出
#   bash scripts/sync-skill.sh /abs/dest           # 指定目标目录
#   bash scripts/sync-skill.sh /abs/dest --check
#
# 只拷白名单里的东西：本地实例配置（kit.config.json / kit.config.repo.json）永不外流。
set -u

KIT=$(cd "$(dirname "$0")/.." && pwd)
MODE=sync; DEST=""
for a in "$@"; do
  case "$a" in
    --check) MODE=check ;;
    *) DEST="$a" ;;
  esac
done
[ -n "$DEST" ] || DEST="$KIT/../../.claude/skills/dsh-ops-kit"

say() { printf '[kit] %s\n' "$*"; }
diffq() { diff -rq \
  --exclude=kit.config.json --exclude=kit.config.repo.json \
  --exclude=.gitignore --exclude=.selfcheck-tmp --exclude=.kit-tmp \
  --exclude=node_modules --exclude=package-lock.json \
  "$KIT" "$DEST" 2>&1; }

if [ "$MODE" = check ]; then
  if [ ! -d "$DEST" ]; then say "目标不存在：$DEST"; exit 2; fi
  OUT=$(diffq) || { printf '%s\n' "$OUT"; say "不一致（上面是差异）——跑一次不带 --check 的同步"; exit 1; }
  say "一致：$DEST"
  exit 0
fi

mkdir -p "$DEST" || { say "建不出目标目录：$DEST"; exit 2; }
for item in SKILL.md README.md kit.config.example.json package.json cordis.patch.yml icon.svg bin dsh docs scripts locale LICENSE CHANGELOG.md; do
  [ -e "$KIT/$item" ] || continue
  cp -a "$KIT/$item" "$DEST/" || { say "拷贝失败：$item"; exit 1; }
done
say "已同步到 $DEST"
OUT=$(diffq) || { printf '%s\n' "$OUT"; say "同步后仍不一致，手工看上面"; exit 1; }
say "校验通过：两份一致"