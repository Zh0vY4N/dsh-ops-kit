#!/usr/bin/env node
// 一条命令改包名（四处联动，避免发出去以后改不动）：
//   package.json.name（全名，可带 @scope）
//   cordis.patch.yml 的 id（短名）与 name（全名）
//   dsh/index.js 的 export const name（短名）
//   SKILL.md frontmatter 的 name（短名）
// 用法：node scripts/rename-package.mjs @scope/pkg
//       node scripts/rename-package.mjs --check    只比对四处是否一致
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const F = {
  pkg: join(KIT, 'package.json'),
  patch: join(KIT, 'cordis.patch.yml'),
  index: join(KIT, 'dsh', 'index.js'),
  skill: join(KIT, 'SKILL.md'),
};
const read = (p) => readFileSync(p, 'utf8');
const shortOf = (full) => String(full).replace(/^@[^/]+\//, '');

const pkg = JSON.parse(read(F.pkg));
const patchTxt = read(F.patch);
const indexTxt = read(F.index);
const skillTxt = read(F.skill);

function snapshot() {
  const pkgNow = JSON.parse(read(F.pkg));
  const patchNow = read(F.patch);
  const indexNow = read(F.index);
  const skillNow = read(F.skill);
  return {
    'package.json.name': pkgNow.name,
    'package.json.bin': Object.keys(pkgNow.bin || {}).join(','),
    'cordis id': (patchNow.match(/^\s+-\s*id:\s*'?([^'\n]+)'?\s*$/m) || [])[1],
    'cordis name': (patchNow.match(/^\s+name:\s*'?([^'\n]+)'?\s*$/m) || [])[1],
    'dsh/index name': (indexNow.match(/^export const name = '([^']+)'/m) || [])[1],
    'SKILL name': (skillNow.match(/^name:\s*(.+)$/m) || [])[1],
  };
}

function report() {
  const got = snapshot();
  for (const [k, v] of Object.entries(got)) console.log('[kit]   ' + k + ' = ' + v);
  const full = got['package.json.name'];
  const want = { 'package.json.bin': shortOf(full), 'cordis id': shortOf(full), 'cordis name': full, 'dsh/index name': shortOf(full), 'SKILL name': shortOf(full) };
  const bad = Object.keys(want).filter((k) => got[k] !== want[k]);
  if (bad.length) console.log('[kit] 不一致：' + bad.join(', '));
  return bad.length === 0;
}

const arg = process.argv[2] || '';
if (!arg || arg === '--check') {
  console.log('[kit] 当前名字：');
  const ok = report();
  console.log(ok ? '[kit] 四处一致' : '[kit] 跑 node scripts/rename-package.mjs <新名字> 统一');
  process.exit(ok ? 0 : 1);
}
if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(arg)) {
  console.error('[kit] 名字不合法（小写、可带 @scope/、不能有大写和空格）：' + arg);
  process.exit(2);
}

const short = shortOf(arg);
pkg.bin = { [short]: pkg.bin[shortOf(pkg.name)] };
pkg.name = arg;
writeFileSync(F.pkg, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
writeFileSync(F.patch, patchTxt
  .replace(/^(\s+-\s*id:\s*)'?[^'\n]+'?\s*$/m, (m, pre) => pre + short)
  .replace(/^(\s+name:\s*)'?[^'\n]+'?\s*$/m, (m, pre) => pre + "'" + arg + "'"), 'utf8');
writeFileSync(F.index, indexTxt.replace(/^export const name = '[^']+'/m, "export const name = '" + short + "'"), 'utf8');
writeFileSync(F.skill, skillTxt.replace(/^name:\s*.+$/m, 'name: ' + short), 'utf8');

console.log('[kit] 已改名 → ' + arg + '（短名 ' + short + '）');
const ok = report();
console.log('[kit] 下一步（cmd / PowerShell / bash 通用）：');
console.log('[kit]   node scripts/selfcheck.mjs');
console.log('[kit]   node scripts/sync-skill.mjs');
process.exit(ok ? 0 : 1);
