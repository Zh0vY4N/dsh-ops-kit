#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { publicFiles, root } from './audit-package.mjs';

function sync() {
  const argv = process.argv.slice(2);
  const check = argv.includes('--check');
  const targets = argv.filter(a => a !== '--check');
  if (targets.length > 1 || targets[0]?.startsWith('-')) throw new Error('用法 node scripts/sync-skill.mjs [目标目录] [--check]');
  const files = publicFiles();
  const short = JSON.parse(files.get('package.json').toString()).name.split('/').pop();
  const dest = path.resolve(targets[0] || process.env.KIT_SKILL_DEST || path.join(root, '../../.claude/skills', short));
  if (dest === root || dest === path.parse(dest).root) throw new Error('请指定独立的 Skill 目录');

  // 先检查全路径，再写文件。避免目标内已有的目录链接或硬链接把写入转到项目之外。
  const directories = new Set();
  for (const rel of files.keys()) {
    const file = path.join(dest, rel);
    for (let dir = path.dirname(file); !directories.has(dir); dir = path.dirname(dir)) {
      directories.add(dir);
      const info = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (info && !info.isDirectory()) throw new Error('目标目录中存在链接或异常路径');
    }
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.nlink > 1)) throw new Error('目标文件类型或链接异常 ' + rel);
  }

  if (!check) {
    for (const [rel, bytes] of files) {
      const file = path.join(dest, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
    }
  }
  const diff = [...files].filter(([rel, bytes]) => {
    const file = path.join(dest, rel);
    return !fs.existsSync(file) || !bytes.equals(fs.readFileSync(file));
  });
  if (diff.length) throw new Error('副本有缺失或内容不一致 ' + diff.map(([rel]) => rel).join(', '));

  // 保留用户的额外文件。只在工具管理的子目录内检查旧版残留，不读取内容。
  function extras(dir) {
    let count = 0;
    for (const item of fs.readdirSync(path.join(dest, dir), { withFileTypes: true })) {
      if (['node_modules', '.kit-tmp', '.selfcheck-tmp', 'kit.config.json', 'kit.config.repo.json'].includes(item.name)) continue;
      const child = dir + '/' + item.name;
      if (item.isDirectory()) count += extras(child);
      else if (!files.has(child)) count++;
    }
    return count;
  }
  const managed = new Set([...files.keys()].filter(r => r.includes('/')).map(r => r.split('/')[0]));
  const extra = [...managed].reduce((sum, dir) => sum + extras(dir), 0);
  if (extra) {
    console.warn('[kit] 副本子目录另有 ' + extra + ' 个未管理文件，已保留，请单独检查。');
    if (check) process.exitCode = 1;
  }
  console.log('[kit] ' + (check ? '已核对' : '已同步并回读') + ' ' + files.size + ' 个公开文件。');
}

try { sync(); }
catch (error) {
  console.error('[kit] ' + (error.code || error instanceof SyntaxError ? '请检查清单格式和目标读写权限' : error.message));
  process.exitCode = 1;
}
