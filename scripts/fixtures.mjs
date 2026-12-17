// 每次测试使用独立临时目录和合成内容。仅清理本次新建的目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function tempRoot() {
  const base = path.resolve(process.env.KIT_TMPDIR || os.tmpdir());
  const dir = fs.mkdtempSync(path.join(base, 'ops-kit-'));
  process.once('exit', () => {
    if (path.dirname(dir) === base && path.basename(dir).startsWith('ops-kit-')) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  return dir;
}

export function fixture(base, guard = false) {
  const dir = path.join(base, guard ? 'guard' : 'e2e');
  const write = (name, text) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  write('kit.config.json', JSON.stringify({
    changelog: 'docs/changelog.md', probes: 'tools/probes.tsv', probeDir: 'tools',
    syntaxGlobs: ['src/*.js'], inlineHtml: [{ file: 'src/index.html' }]
  }));
  write('docs/changelog.md', guard ? '# 无法解析的例子\n' : '## 1 · 预览页\n- 检查页面按钮\n');
  write('src/main.js', 'export const ready = true;\n');
  write('src/index.html', '<script>document.title = "demo";</script>\n');
  write('tools/probes.tsv', 'demo\tcheck.mjs\t示例\t界面\t1\tsrc/*.js\n');
  write('tools/check.mjs', 'console.log(\'RESULT {"ok":true}\');\n');
  return dir;
}
