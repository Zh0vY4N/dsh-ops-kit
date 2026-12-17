#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { root, publicFiles, compareList, inspect } from './audit-package.mjs';
import { tempRoot } from './fixtures.mjs';

const files = publicFiles();
const tmp = tempRoot();
const src = path.join(tmp, 'package');
const dest = path.join(tmp, 'skill');
const file = rel => path.join(src, rel);
const copy = rel => path.join(dest, rel);
const write = (rel, bytes) => {
  fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
  fs.writeFileSync(file(rel), bytes);
};
for (const [rel, bytes] of files) write(rel, bytes);

const pkg = JSON.parse(files.get('package.json').toString());
for (const forbidden of ['../private.js', 'panel', 'panel/**', '.env', 'kit.config.json', 'panel/state.sqlite', 'scripts/other.json']) {
  write('package.json', JSON.stringify({ ...pkg, files: [...pkg.files, forbidden] }));
  assert.throws(() => publicFiles(src), /必须逐条列出/);
}
write('package.json', files.get('package.json'));
assert.throws(() => compareList(files, [...files.keys(), 'README.private.md']), /实际文件清单/);
assert.throws(() => compareList(files, [...files.keys()].slice(1)), /实际文件清单/);
console.log('[kit] PASS  清单遗漏、额外入口和私有文件阻断');

const renamed = spawnSync(process.execPath, [file('scripts/rename-package.mjs'), '@demo/demo-kit'], {
  cwd: src, windowsHide: true, encoding: 'utf8', timeout: 15000
});
assert.equal(renamed.status, 0);
assert.ok(JSON.parse(fs.readFileSync(file('package.json'))).bin['demo-kit']);
for (const rel of ['package.json', 'cordis.patch.yml', 'dsh/index.js', 'SKILL.md']) write(rel, files.get(rel));
console.log('[kit] PASS  派生包改名保留面板命令');

for (const example of [
  ['Z', ':/', 'example'].join(''), ['/', 'home/', 'example/work'].join(''),
  'npm_' + 'a'.repeat(24), 'Bearer ' + '0'.repeat(20),
  'sessionId = "' + 's'.repeat(12) + '"', 'mail' + '@' + 'example.invalid',
  '-----BEGIN ' + 'PRIVATE KEY-----', 'password=' + '"private-value"',
  'api_key=' + 'x'.repeat(20), '?sid=' + 'y'.repeat(16),
  'Cookie: ' + 'session=' + 'y'.repeat(18)
]) {
  assert.throws(() => inspect('SKILL.md', Buffer.from(example)),
    error => error.message.includes('疑似') && !error.message.includes(example));
}
const png = 'docs/images/console.png';
assert.throws(() => inspect(png, Buffer.concat([files.get(png), Buffer.from('private')])), /元数据/);
console.log('[kit] PASS  合成隐私样例、凭据、附带数据与诊断脱敏');

const sync = (...args) => spawnSync(process.execPath, [file('scripts/sync-skill.mjs'), dest, ...args], {
  cwd: src, windowsHide: true, encoding: 'utf8', timeout: 15000
});
write('kit.config.repo.json', '{}');
write('panel/extra.json', '{}');
write('scripts/extra.mjs', '');
assert.equal(sync('--check').status, 1);
assert.equal(fs.existsSync(dest), false);
assert.equal(sync().status, 0);
assert.equal(sync('--check').status, 0);
for (const rel of ['kit.config.repo.json', 'panel/extra.json', 'scripts/extra.mjs']) assert.equal(fs.existsSync(copy(rel)), false);
fs.writeFileSync(copy('kit.config.json'), '{}');
fs.appendFileSync(copy('panel/dispatch.js'), '\n');
assert.equal(sync('--check').status, 1);
assert.equal(sync().status, 0);
assert.equal(sync('--check').status, 0);
assert.equal(fs.readFileSync(copy('kit.config.json'), 'utf8'), '{}');
fs.writeFileSync(copy('panel/local.json'), '{}');
assert.equal(sync().status, 0);
assert.equal(fs.existsSync(copy('panel/local.json')), true);
assert.equal(sync('--check').status, 1);
const target = path.join(tmp, 'outside.md');
fs.linkSync(copy('SKILL.md'), target);
assert.equal(sync().status, 1);
fs.appendFileSync(file('SKILL.md'), '\n' + 'npm_' + 'z'.repeat(24));
assert.throws(() => publicFiles(src), /疑似/);
console.log('[kit] PASS  Skill 全量同步、只读比对、本地配置保留、文件漂移和链接保护');
