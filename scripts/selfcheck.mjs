#!/usr/bin/env node
/**
 * dsh-ops-kit 自检（不依赖 bash）——Windows 的 cmd / PowerShell 里也能直接跑。
 * 与 scripts/selfcheck.sh 同一套 12 步；改完这套 kit 跑这一条，全绿才算没退化。
 *
 * 用法：node scripts/selfcheck.mjs
 *   夹具不在（开源副本里通常没有）时对应步骤打 SKIP，不算失败。
 *   环境变量覆盖：KIT_FIXTURE / KIT_GUARD / NODE_BIN / PYTHON_BIN
 * 退出码：0 全过（允许 SKIP）／1 有 FAIL
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = process.env.KIT_FIXTURE || path.resolve(KIT, '../../.probe/kit-smoke/e2e');
const GUARD = process.env.KIT_GUARD || path.resolve(KIT, '../../.probe/kit-smoke/guard');
const NODE = process.env.NODE_BIN || process.execPath;
const PY = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');

let pass = 0, fail = 0, skip = 0;
const say = (s) => console.log('[kit] ' + s);
const good = (s) => { pass++; say('PASS  ' + s); };
const bad = (s) => { fail++; say('FAIL  ' + s); };
const skp = (s) => { skip++; say('SKIP  ' + s); };
const tail = (s, n = 5) => String(s || '').trim().split('\n').slice(-n).join('\n');
const grab = (s, re) => { const m = String(s || '').split('\n').filter((l) => re.test(l)); return m.length ? m[m.length - 1].trim() : ''; };

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 180000, ...opts });
  return { code: r.status === null ? 1 : r.status, out: (r.stdout || '') + (r.stderr || ''), err: r.error };
}

// 临时目录：kit 目录 → 当前目录 → 系统临时目录
let TMP = '';
for (const cand of [path.join(KIT, '.selfcheck-tmp'), path.join(process.cwd(), '.selfcheck-tmp'), path.join(os.tmpdir(), 'dsh-ops-kit-selfcheck')]) {
  try { fs.rmSync(cand, { recursive: true, force: true }); fs.mkdirSync(cand, { recursive: true }); TMP = cand; break; } catch { /* 下一个候选 */ }
}
const cleanup = () => { if (TMP) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ } } };
process.on('exit', cleanup);

say('selfcheck  kit=' + KIT);
say('           fixture=' + FIX);
say('           guard=' + GUARD);
say('           node=' + NODE + '  python=' + PY);

// 1 语法
let r = run(NODE, ['--check', path.join(KIT, 'bin/dream.mjs')]);
r.code === 0 ? good('node --check bin/dream.mjs') : bad('node --check bin/dream.mjs\n' + tail(r.out));
r = run(PY, ['-B', '-c', "import ast,sys;ast.parse(open(sys.argv[1],encoding='utf-8').read())", path.join(KIT, 'bin/verify.py')]);
r.code === 0 ? good('ast.parse bin/verify.py') : bad('ast.parse bin/verify.py\n' + tail(r.out));
r = run(NODE, ['--check', path.join(KIT, 'dsh/index.js')]);
r.code === 0 ? good('node --check dsh/index.js') : bad('node --check dsh/index.js\n' + tail(r.out));

// 2 配置样例
let okCfg = false, why = '';
try {
  const c = JSON.parse(fs.readFileSync(path.join(KIT, 'kit.config.example.json'), 'utf8'));
  const need = ['changelog', 'lessons', 'probes', 'syntaxGlobs'];
  const miss = need.filter((k) => !(k in c));
  if (miss.length) why = '缺键 ' + miss.join(',');
  else if (/(^|[^A-Za-z0-9])[A-Za-z]:[\\/]/.test(JSON.stringify(c))) why = '样例里出现盘符绝对路径';
  else okCfg = true;
} catch (e) { why = e.message; }
okCfg ? good('kit.config.example.json 可解析、必需键齐、无绝对路径') : bad('kit.config.example.json：' + why);

// 3 硬编码盘符路径
{
  const targets = ['bin', 'dsh', 'scripts', 'package.json', 'kit.config.example.json'].map((p) => path.join(KIT, p));
  const bad1 = [];
  const walk = (p) => {
    const st = fs.statSync(p);
    if (st.isDirectory()) { for (const f of fs.readdirSync(p)) walk(path.join(p, f)); return; }
    if (!/\.(m?js|py|sh|json|yml|md)$/.test(p)) return;
    const t = fs.readFileSync(p, 'utf8');
    if (/(^|[^A-Za-z0-9])[A-Za-z]:[\\/]/.test(t)) bad1.push(path.relative(KIT, p));
  };
  for (const t of targets) if (fs.existsSync(t)) walk(t);
  bad1.length ? bad('出现盘符绝对路径：' + bad1.join(', ')) : good('bin/ dsh/ scripts/ package.json 与 example 里没有盘符绝对路径');
}

const fixCfg = path.join(FIX, 'kit.config.json');
// 4 夹具：daily
if (fs.existsSync(fixCfg)) {
  r = run(NODE, [path.join(KIT, 'bin/dream.mjs'), '--daily', '--apply', '--force'], { cwd: FIX });
  r.code === 0 && r.out.includes('结论：')
    ? good('夹具 --daily --apply（' + grab(r.out, /结论：/) + '）')
    : bad('夹具 --daily --apply rc=' + r.code + '\n' + tail(r.out));
} else skp('夹具 --daily（没有 ' + fixCfg + '）');

// 5 夹具：verify 全跑
if (fs.existsSync(fixCfg)) {
  r = run(PY, [path.join(KIT, 'bin/verify.py'), '--probes=all'], { cwd: FIX });
  r.code === 0 && r.out.includes('verify ok:')
    ? good('夹具 verify --probes=all（' + grab(r.out, /verify ok:/) + '）')
    : bad('夹具 verify --probes=all rc=' + r.code + '\n' + tail(r.out));
} else skp('夹具 verify（没有 ' + fixCfg + '）');

// 6 防呆：解析到 0 条
if (fs.existsSync(GUARD)) {
  r = run(NODE, [path.join(KIT, 'bin/dream.mjs'), '--daily', '--apply', '--force'], { cwd: GUARD });
  r.code === 0 && r.out.includes('解析到 0 条')
    ? good('防呆：认不出的标题会 WARN「解析到 0 条」')
    : bad('防呆：认不出的标题会 WARN「解析到 0 条」rc=' + r.code + '\n' + tail(r.out));
} else skp('防呆（没有 ' + GUARD + ' 夹具）');

// 7 无配置时非 0 退出且不写文件
if (!TMP) skp('无配置时非 0 退出（建不出临时目录）');
else {
  const dir = path.join(TMP, 'noconfig');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['bin/dream.mjs', 'bin/verify.py']) fs.copyFileSync(path.join(KIT, f), path.join(dir, path.basename(f)));
  const before = fs.readdirSync(dir).sort().join(',');
  const a = run(NODE, [path.join(dir, 'dream.mjs'), '--daily'], { cwd: dir });
  const b = run(PY, [path.join(dir, 'verify.py')], { cwd: dir });
  const after = fs.readdirSync(dir).sort().join(',');
  a.code !== 0 && b.code !== 0 && before === after
    ? good('没有 kit.config.json 时两个脚本都非 0 退出且不写文件（' + a.code + ' / ' + b.code + '）')
    : bad('没有 kit.config.json 时行为不对（rc=' + a.code + ' / ' + b.code + '，目录变化=' + (before !== after) + '）');
}

// 8 本地实例配置不许进 git
{
  const hasInstance = ['kit.config.json', 'kit.config.repo.json'].some((f) => fs.existsSync(path.join(KIT, f)));
  if (!hasInstance) good('kit 目录里没有本地实例配置');
  else {
    let gi = '';
    try { gi = fs.readFileSync(path.join(KIT, '.gitignore'), 'utf8'); } catch { /* 没有 .gitignore */ }
    /^kit\.config\.json$/m.test(gi) ? good('本地实例配置（kit.config*.json）被 .gitignore 覆盖')
      : bad('本地实例配置没被 .gitignore 覆盖——它含本机真实路径，会被提交/开源');
  }
}

// 9 插件形态自测
r = run(NODE, [path.join(KIT, 'scripts/test-plugin.mjs')]);
r.code === 0 && r.out.includes('plugin 自测通过')
  ? good('dsh 插件形态自测（scripts/test-plugin.mjs）')
  : bad('dsh 插件形态自测（scripts/test-plugin.mjs）\n' + tail(r.out));

// 10 包名四处一致
r = run(NODE, [path.join(KIT, 'scripts/rename-package.mjs'), '--check']);
r.code === 0 ? good('包名四处一致（package.json / cordis / dsh/index / SKILL.md）')
  : bad('包名不一致：' + tail(r.out, 3));

// 11 发布必需文件
{
  let msg = '';
  try {
    const p = JSON.parse(fs.readFileSync(path.join(KIT, 'package.json'), 'utf8'));
    const need = ['LICENSE', 'CHANGELOG.md'];
    const missInFiles = need.filter((n) => (p.files || []).indexOf(n) < 0);
    const missOnDisk = need.filter((n) => !fs.existsSync(path.join(KIT, n)));
    msg = missInFiles.length ? 'files 缺 ' + missInFiles.join(',') : (missOnDisk.length ? '文件缺 ' + missOnDisk.join(',') : '');
  } catch (e) { msg = e.message; }
  msg ? bad('发布必需文件：' + msg) : good('发布必需文件齐（LICENSE / CHANGELOG.md 存在且进了 files）');
}

// 12 双击入口：两个 bat 在盘上且是纯 ASCII（中文会让 .bat 在 OEM 代码页下乱码）
{
  const miss = ['check.bat', 'gate.bat'].filter((n) => !fs.existsSync(path.join(KIT, n)));
  const nonAscii = ['check.bat', 'gate.bat'].filter((n) => {
    const p = path.join(KIT, n);
    if (!fs.existsSync(p)) return false;
    return /[^\x00-\x7F]/.test(fs.readFileSync(p, 'utf8'));
  });
  if (miss.length) bad('双击入口缺：' + miss.join(','));
  else if (nonAscii.length) bad('双击入口不是纯 ASCII（.bat 会乱码）：' + nonAscii.join(','));
  else good('双击入口齐且纯 ASCII（check.bat / gate.bat）');
}

// 13 同步用的副本比对（有副本才验）
{
  const dest = process.env.KIT_SKILL_DEST || path.resolve(KIT, '../../.claude/skills/dsh-ops-kit');
  if (!fs.existsSync(dest)) skp('skills 副本不存在（' + dest + '）');
  else {
    // 关键文件逐字节比对（全量比对用 node scripts/sync-skill.mjs --check）
    const key = ['SKILL.md', 'bin/dream.mjs', 'bin/verify.py', 'package.json'];
    const diff = key.filter((f) => {
      const a = path.join(KIT, f), b = path.join(dest, f);
      if (!fs.existsSync(b)) return true;
      return fs.readFileSync(a).compare(fs.readFileSync(b)) !== 0;
    });
    diff.length ? bad('skills 副本与仓库不一致：' + diff.join(', ') + '（跑 node scripts/sync-skill.mjs）')
      : good('skills 副本与仓库一致（' + dest + '）');
  }
}

say('———— ' + pass + ' passed, ' + fail + ' failed, ' + skip + ' skipped ————');
if (fail !== 0) { say('结论：有不通过项，先别用这份 kit'); process.exitCode = 1; }
else if (skip !== 0) say('结论：selfcheck 全绿（其中 ' + skip + ' 项 SKIP：夹具/副本不在，只验了语法与配置）');
else say('结论：selfcheck 全绿');