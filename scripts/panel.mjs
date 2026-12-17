#!/usr/bin/env node
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error('面板需要 Node.js 24 或更新版本，原有插件和 Skill 工具仍可在 Node.js 20+ 下使用。');
  process.exitCode = 1;
} else if (process.argv.slice(2).some(arg => !['--help', '-h'].includes(arg))) {
  console.error('参数无法识别。请用 dsh-ops-kit --help 查看启动方式。');
  process.exitCode = 2;
} else {
  const { main } = await import('../panel/serve.mjs');
  await main();
}
