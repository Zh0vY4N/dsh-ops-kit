#!/usr/bin/env bash
# dsh-ops-kit 自检 —— 改完这套 kit 跑这一条，全绿才算没退化。
# 用法：bash scripts/selfcheck.sh
#   夹具不在（开源副本里通常没有）时对应步骤打 SKIP，不算失败。
#   可用环境变量覆盖：KIT_FIXTURE / KIT_GUARD / NODE_BIN / PYTHON_BIN
# 退出码：0 全过（允许 SKIP）／1 有 FAIL
set -u

KIT_DIR=$(cd "$(dirname "$0")/.." && pwd)
FIX=${KIT_FIXTURE:-"$KIT_DIR/../../.probe/kit-smoke/e2e"}
GUARD=${KIT_GUARD:-"$KIT_DIR/../../.probe/kit-smoke/guard"}
NODE=${NODE_BIN:-node}
PY=${PYTHON_BIN:-python}

pass=0; fail=0; skip=0
say()  { printf '[kit] %s\n' "$*"; }
good() { pass=$((pass+1)); say "PASS  $1"; }
bad()  { fail=$((fail+1)); say "FAIL  $1"; }
skp()  { skip=$((skip+1)); say "SKIP  $1"; }

say "selfcheck  kit=$KIT_DIR"
say "           fixture=$FIX"
say "           guard=$GUARD"

# ---------- 1 语法 ----------
if "$NODE" --check "$KIT_DIR/bin/dream.mjs" >/dev/null 2>&1; then
  good "node --check bin/dream.mjs"
else
  bad "node --check bin/dream.mjs"
fi

if "$PY" -B -c "import ast,sys;ast.parse(open(sys.argv[1],encoding='utf-8').read())" "$KIT_DIR/bin/verify.py" >/dev/null 2>&1; then
  good "ast.parse bin/verify.py"
else
  bad "ast.parse bin/verify.py"
fi

# ---------- 2 配置样例 ----------
if "$NODE" -e 'const c=require(process.argv[1]);
const need=["changelog","lessons","probes","syntaxGlobs"];
const miss=need.filter(k=>!(k in c));
if(miss.length){console.error("缺键: "+miss.join(","));process.exit(1)}
if(/(^|[^A-Za-z0-9])[A-Za-z]:[\\/]/.test(JSON.stringify(c))){console.error("样例里出现绝对路径");process.exit(1)}
' "$KIT_DIR/kit.config.example.json" >/dev/null 2>&1; then
  good "kit.config.example.json 可解析、必需键齐、无绝对路径"
else
  bad "kit.config.example.json 可解析、必需键齐、无绝对路径"
fi

# ---------- 3 硬编码路径 ----------
if grep -rEq '(^|[^A-Za-z0-9])[A-Za-z]:[\\/]' "$KIT_DIR/bin" "$KIT_DIR/dsh" "$KIT_DIR/scripts" "$KIT_DIR/package.json" "$KIT_DIR/kit.config.example.json" 2>/dev/null; then
  bad "bin/ dsh/ scripts/ package.json 与 example 里没有盘符绝对路径"
else
  good "bin/ dsh/ scripts/ package.json 与 example 里没有盘符绝对路径"
fi

# ---------- 4 夹具：daily ----------
if [ -f "$FIX/kit.config.json" ]; then
  OUT=$(cd "$FIX" && "$NODE" "$KIT_DIR/bin/dream.mjs" --daily --apply --force 2>&1); RC=$?
  if [ $RC -eq 0 ] && printf '%s' "$OUT" | grep -q '结论：'; then
    good "夹具 --daily --apply（$(printf '%s' "$OUT" | grep -o '结论：.*' | tail -1)）"
  else
    bad "夹具 --daily --apply rc=$RC"
    printf '%s\n' "$OUT" | tail -5
  fi
else
  skp "夹具 --daily（没有 $FIX/kit.config.json）"
fi

# ---------- 5 夹具：verify 全跑 ----------
if [ -f "$FIX/kit.config.json" ]; then
  OUT=$(cd "$FIX" && "$PY" "$KIT_DIR/bin/verify.py" --probes=all 2>&1); RC=$?
  if [ $RC -eq 0 ] && printf '%s' "$OUT" | grep -q 'verify ok:'; then
    good "夹具 verify --probes=all（$(printf '%s' "$OUT" | grep -o 'verify ok:.*' | tail -1)）"
  else
    bad "夹具 verify --probes=all rc=$RC"
    printf '%s\n' "$OUT" | tail -5
  fi
else
  skp "夹具 verify（没有 $FIX/kit.config.json）"
fi

# ---------- 6 防呆：解析到 0 条要告警，不许装作干净 ----------
if [ -d "$GUARD" ]; then
  OUT=$(cd "$GUARD" && "$NODE" "$KIT_DIR/bin/dream.mjs" --daily --apply --force 2>&1); RC=$?
  if [ $RC -eq 0 ] && printf '%s' "$OUT" | grep -q '解析到 0 条'; then
    good "防呆：认不出的标题会 WARN「解析到 0 条」"
  else
    bad "防呆：认不出的标题会 WARN「解析到 0 条」rc=$RC"
  fi
else
  skp "防呆（没有 $GUARD 夹具）"
fi

# ---------- 7 无配置时非 0 退出且不写文件 ----------
# 临时目录：优先 kit 目录下，其次当前目录，再次 TMPDIR；都建不出来就跳过这一步
TMP=""
for cand in "$KIT_DIR/.selfcheck-tmp" "./.selfcheck-tmp" "${TMPDIR:-/tmp}/dsh-ops-kit-selfcheck"; do
  rm -rf "$cand" 2>/dev/null
  if mkdir -p "$cand" 2>/dev/null; then TMP="$cand"; break; fi
done
if [ -z "$TMP" ]; then
  skp "无配置时非 0 退出（建不出临时目录）"
else
trap 'rm -rf "$TMP"' EXIT INT TERM
cp "$KIT_DIR/bin/dream.mjs" "$KIT_DIR/bin/verify.py" "$TMP/" 2>/dev/null
( cd "$TMP" && "$NODE" dream.mjs --daily >/dev/null 2>&1 ); RC1=$?
( cd "$TMP" && "$PY" verify.py >/dev/null 2>&1 ); RC2=$?
COUNT=$(ls -A "$TMP" | wc -l)
if [ "$RC1" -ne 0 ] && [ "$RC2" -ne 0 ] && [ "$COUNT" -eq 2 ]; then
  good "没有 kit.config.json 时两个脚本都非 0 退出且不写文件（$RC1 / $RC2）"
else
  bad "没有 kit.config.json 时两个脚本都非 0 退出且不写文件（$RC1 / $RC2，目录里 $COUNT 项）"
fi
rm -rf "$TMP"
fi

# ---------- 8 本地实例配置不许进 git ----------
if [ -f "$KIT_DIR/kit.config.json" ] || [ -f "$KIT_DIR/kit.config.repo.json" ]; then
  if grep -q '^kit\.config\.json$' "$KIT_DIR/.gitignore" 2>/dev/null; then
    good "本地实例配置（kit.config*.json）被 .gitignore 覆盖"
  else
    bad "本地实例配置没被 .gitignore 覆盖——它含本机真实路径，会被提交/开源"
  fi
else
  good "kit 目录里没有本地实例配置"
fi

# ---------- 9 插件形态自测（不装进 dsh） ----------
PLG=$("$NODE" "$KIT_DIR/scripts/test-plugin.mjs" 2>&1); PLGRC=$?
if [ $PLGRC -eq 0 ] && printf '%s' "$PLG" | grep -q 'plugin 自测通过'; then
  good "dsh 插件形态自测（scripts/test-plugin.mjs）"
else
  bad "dsh 插件形态自测（scripts/test-plugin.mjs）"
fi

# ---------- 11 包名四处一致（输出用变量接，临时目录此时已删） ----------
REN=$("$NODE" "$KIT_DIR/scripts/rename-package.mjs" --check 2>&1); RENRC=$?
if [ $RENRC -eq 0 ]; then
  good "包名四处一致（package.json / cordis / dsh/index / SKILL.md）"
else
  bad "包名不一致：$(printf '%s' "$REN" | tr '\n' ' ')"
fi

# ---------- 12 发布必需文件 ----------
PUB=$("$NODE" -e '
const fs=require("fs"), path=require("path");
const dir=process.argv[1];
const p=JSON.parse(fs.readFileSync(path.join(dir,"package.json"),"utf8"));
const need=["LICENSE","CHANGELOG.md"];
const missInFiles=need.filter(n=>(p.files||[]).indexOf(n)<0);
const missOnDisk=need.filter(n=>!fs.existsSync(path.join(dir,n)));
console.log(missInFiles.length?("files 缺 "+missInFiles.join(",")):(missOnDisk.length?("文件缺 "+missOnDisk.join(",")):"ok"));
' "$KIT_DIR" 2>&1)
if [ "$PUB" = "ok" ]; then
  good "发布必需文件齐（LICENSE / CHANGELOG.md 存在且进了 files）"
else
  bad "发布必需文件：$PUB"
fi

# ---------- 汇总 ----------

say "———— $pass passed, $fail failed, $skip skipped ————"
if [ "$fail" -ne 0 ]; then
  say "结论：有不通过项，先别用这份 kit"
  exit 1
fi
if [ "$skip" -ne 0 ]; then
  say "结论：selfcheck 全绿（其中 $skip 项 SKIP：临时目录/夹具/副本不可用，那一项没验）"
else
  say "结论：selfcheck 全绿"
fi
exit 0