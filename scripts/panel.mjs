#!/usr/bin/env node
if (process.argv[2] === '--plan') {
  try {
    const { preview } = await import('./preview.mjs');
    if (process.argv.length > 5) throw new Error('目标请用引号包起来');
    console.log(JSON.stringify(preview(process.argv[3], process.argv[4]), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
} else if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error('面板需要 Node.js 24 或更新版本，原有插件和 Skill 工具仍可在 Node.js 20+ 下使用。');
  process.exitCode = 1;
} else if (process.argv.length > 3 || process.argv.slice(2).some(arg => !['--help', '-h', '--open'].includes(arg))) {
  console.error('参数无法识别。请用 dsh-ops-kit --help 查看启动方式。');
  process.exitCode = 2;
} else {
  const { main } = await import('../panel/serve.mjs');
  if (process.argv.length > 2 && process.argv[2] !== '--open') console.log('离线预览分工  dsh-ops-kit --plan "目标" [dual|team]');
  await main({ open: process.argv[2] === '--open' });
}
