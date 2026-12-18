#!/usr/bin/env node
// npm 打包与 Skill 同步共用逐文件清单。检查只报告类别和行号，避免再次输出原文。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const checks = [
  ['本机绝对路径', /(?:^|[^a-z0-9])[a-z]:[\\/]|\/(?:home|Users)\/[^/\s<>]+\/|file:\/\/\/|\\\\[a-z0-9_-]+\\(?:Users|share)\\/i],
  ['账号或设备标识', /(?:user|account|machine|device|session|thread|profile)[_-]?id["']?\s*[:=]\s*["'][\w-]{10,}["']|\b(?:DESKTOP|LAPTOP)-[A-Z0-9]{5,}\b|\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/i],
  ['个人联系方式或证件号码', /(?<![\w.+-])[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|(?<!\d)(?:1[3-9]\d{9}|\d{17}[\dx])(?!\d)/i],
  ['私钥或服务令牌', /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_|github_pat_|npm_|xox[baprs]-)[\w-]{20,}|\bAKIA[A-Z0-9]{16}\b|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{8,}/],
  ['凭据或鉴权参数', /(?:\bBearer\s+[\w.+/=-]{12,}|https?:\/\/[^\s/:@]+:[^\s/@]+@|(?:_authToken|access[_-]?token|refresh[_-]?token|api[_-]?key|passwd|password|client[_-]?secret|密钥|密码|令牌)["']?\s*[:=：]\s*["'][^"'\s<>$]{6,}["']|[?&](?:token|key|signature)=[\w+/%=-]{8,})/i],
  ['明文鉴权字段', /(?:_authToken|access[_-]?token|refresh[_-]?token|api[_-]?key|passwd|password|client[_-]?secret|密钥|密码|口令|令牌)["']?\s*[:=：]\s*[\w+/=-]{8,}/i],
  ['会话或身份参数', /[?&](?:sid|session[_-]?id|user[_-]?id|auth|access[_-]?token)=[\w+/%=-]{8,}|(?:cookie|authorization)\s*[:=]\s*["']?[\w+/=-]{10,}/i],
];

function verifyImage(bytes) {
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return false;
  const accepted = ['IHDR', 'PLTE', 'IDAT', 'IEND', 'sRGB', 'sBIT', 'gAMA', 'cHRM', 'pHYs', 'tRNS'];
  let hasData = false;
  for (let at = 8; at + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(at);
    const chunk = bytes.toString('latin1', at + 4, at + 8);
    if (!accepted.includes(chunk) || (at === 8 && chunk !== 'IHDR')) return false;
    at += size + 12;
    if (chunk === 'IDAT') hasData = true;
    if (chunk === 'IEND') return hasData && !size && at === bytes.length;
  }
  return false;
}

export function inspect(rel, bytes) {
  if (rel === 'docs/images/console.png') {
    if (!verifyImage(bytes)) throw new Error(rel + ' 请检查图片格式、附加元数据和尾部内容');
    return;
  }
  let content;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error(rel + ' 需要 UTF-8 文本'); }
  if (content.includes('\0')) throw new Error(rel + ' 含二进制内容');
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const [kind, pattern] of checks) {
      if (pattern.test(lines[i])) throw new Error(rel + ' 第 ' + (i + 1) + ' 行疑似含' + kind);
    }
  }
}

function allowed(rel) {
  return typeof rel === 'string' &&
    (/^(?:LICENSE|README\.md|SKILL\.md|CHANGELOG\.md|kit\.config\.example\.json|icon\.svg|cordis\.patch\.yml|(?:check|gate|open-panel)\.bat|locale\/(?:en|zh)\.json|docs\/images\/console\.png)$/.test(rel) ||
    /^(?:docs\/[A-Z]+\.md|(?:bin|dsh|scripts|panel(?:\/lib)?)\/[a-z][a-z0-9-]*\.(?:m?js|sh|py|html|css))$/.test(rel));
}

function readFile(dir, rel) {
  let location = dir;
  for (const part of rel.split('/')) {
    location = path.join(location, part);
    const stat = fs.lstatSync(location, { throwIfNoEntry: false });
    if (!stat || (location === path.join(dir, rel) ? !stat.isFile() : !stat.isDirectory())) {
      throw new Error('文件缺失、链接或类型异常 ' + rel);
    }
  }
  const bytes = fs.readFileSync(location);
  inspect(rel, bytes);
  return bytes;
}

export function publicFiles(dir = root) {
  const files = new Map([['package.json', readFile(dir, 'package.json')]]);
  const pkg = JSON.parse(files.get('package.json').toString('utf8'));
  if (!Array.isArray(pkg.files) || !pkg.files.length || !pkg.files.every(allowed) ||
      new Set(pkg.files).size !== pkg.files.length) throw new Error('package.json 的 files 必须逐条列出可公开的文件，禁止目录、通配符、重复项和私有配置');
  for (const rel of pkg.files) files.set(rel, readFile(dir, rel));
  return files;
}

export function compareList(files, paths) {
  const actual = new Set(paths);
  if (actual.size !== paths.length || files.size !== actual.size || [...files.keys()].some(k => !actual.has(k))) {
    throw new Error('npm 的实际文件清单和公开清单不符，请检查额外的 README、许可证、bin 和依赖');
  }
}

function verifyPack(files) {
  // --ignore-scripts 避免 dry-run 再次进入 prepack。离线核对 npm 自动附带的文件。
  const npm = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const args = ['pack', '--json', '--dry-run', '--offline', '--ignore-scripts', '--workspaces=false'];
  const cli = fs.existsSync(npm) && /npm-cli\.js$/i.test(npm);
  const result = spawnSync(cli ? process.execPath : 'npm', cli ? [npm, ...args] : args,
    { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  if (result.status !== 0) throw new Error('npm 离线打包预检失败，请使用 npm run audit:package 核实 npm 环境');
  let listing;
  try { listing = JSON.parse(result.stdout)[0].files.map(f => f.path); }
  catch { throw new Error('npm 离线打包清单无法解析'); }
  compareList(files, listing);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const files = publicFiles();
    verifyPack(files);
    console.error('[kit] 通过公开文件检查和 npm 离线清单核对，共 ' + files.size + ' 个文件。请另行复核截图内容。');
  } catch (error) {
    console.error('[kit] 打包已阻止。' + (error.code || error instanceof SyntaxError ? '请检查文件读取权限和清单格式' : error.message));
    process.exitCode = 1;
  }
}
