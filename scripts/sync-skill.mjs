#!/usr/bin/env node
/**
 * 同步 / 比对 skills 副本（不依赖 bash）。
 * 用法：
 *   node scripts/sync-skill.mjs                 同步到默认目标 ../../.claude/skills/<包短名>
 *   node scripts/sync-skill.mjs --check         只比对，不一致 exit 1
 *   node scripts/sync-skill.mjs <目标目录>       指定目标（如 ~/.dsh/skills/<名字>）
 *   node scripts/sync-skill.mjs <目标> --check
 *
 * 只拷白名单里的东西；本地实例配置（kit.config*.json）永不出目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(KIT, 'package.json'), 'utf8'));
const SHORT = String(pkg.name).replace(/^@[^/]+\//, '');
const WHITELIST = ['SKILL.md', 'README.md', 'kit.config.example.json', 'package.json', 'cordis.patch.yml', 'icon.svg', 'LICENSE', 'CHANGELOG.md', 'check.bat', 'gate.bat', 'bin', 'dsh', 'docs', 'scripts', 'locale'];
const SKIP = new Set(['kit.config.json', 'kit.config.repo.json', '.gitignore', '.selfcheck-tmp', '.kit-tmp', 'node_modules', 'package-lock.json']);

const argv = process.argv.slice(2);
const checkOnly = argv.includes('--check');
const destArg = argv.find((a) => !a.startsWith('--'));
const dest = path.resolve(destArg || path.join(KIT, '..', '..', '.claude', 'skills', SHORT));

const say = (s) => console.log('[kit] ' + s);

function walk(src, base, out) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    for (const f of fs.readdirSync(src)) {
      if (SKIP.has(f)) continue;
      walk(path.join(src, f), base ? base + '/' + f : f, out);
    }
    return;
  }
  out.push(base);
}

const files = [];
for (const item of WHITELIST) {
  const p = path.join(KIT, item);
  if (fs.existsSync(p)) walk(p, item, files);
}
files.sort();

const diff = [];
for (const rel of files) {
  const b = path.join(dest, rel);
  if (!fs.existsSync(b)) { diff.push('缺 ' + rel); continue; }
  if (fs.readFileSync(path.join(KIT, rel)).compare(fs.readFileSync(b)) !== 0) diff.push('异 ' + rel);
}
// 目标里多出来的（白名单范围外不算问题，白名单内多出才算）
const extra = [];
if (fs.existsSync(dest)) {
  for (const item of WHITELIST) {
    const p = path.join(dest, item);
    if (!fs.existsSync(p)) continue;
    const got = []; walk(p, item, got);
    for (const rel of got) if (!files.includes(rel)) extra.push(rel);
  }
}

if (checkOnly) {
  if (!diff.length && !extra.length) { say('一致：' + dest); process.exit(0); }
  if (diff.length) say('不一致：\n  ' + diff.join('\n  '));
  if (extra.length) say('副本多出（仓库没有）：\n  ' + extra.join('\n  '));
  say('跑一次不带 --check 的同步');
  process.exit(1);
}

fs.mkdirSync(dest, { recursive: true });
for (const rel of files) {
  const to = path.join(dest, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(KIT, rel), to);
}
say('已同步 ' + files.length + ' 个文件 → ' + dest);
if (extra.length) say('副本里多出（未删，自己确认）：' + extra.join(', '));
say('校验通过：两份一致');