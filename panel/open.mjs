// Only a human command or an explicit CLI flag can start the local preview.
import { spawn } from 'node:child_process';
import path from 'node:path';

export function browserCommand(port, platform = process.platform) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('无效端口');
  const url = 'http://127.0.0.1:' + port + '/';
  if (platform === 'win32') return [path.join(process.env.SystemRoot || '', 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url]];
  if (platform === 'darwin') return ['/usr/bin/open', [url]];
  return ['xdg-open', [url]];
}

export function openBrowser(port) {
  const [program, args] = browserCommand(port);
  return new Promise(resolve => {
    const child = spawn(program, args, { shell: false, windowsHide: true, stdio: 'ignore' });
    const timer = setTimeout(() => { child.unref(); resolve(false); }, 3500);
    function done(ok) { clearTimeout(timer); resolve(ok); }
    child.once('error', () => done(false));
    child.once('exit', code => done(code === 0));
  });
}

// One instance per plugin lifetime. No model tool can supply a URL, port, or credentials.
export function panelCommand(open = openBrowser) {
  let server, pending, disposed = false;
  async function stop() {
    if (pending) await pending.catch(() => {});
    const own = server;
    server = undefined;
    if (own?.listening) await new Promise(resolve => own.close(resolve));
  }
  async function startPreview() {
    const { start } = await import('./serve.mjs');
    if (disposed) throw new Error();
    server = await start({ subscription: false });
    return server;
  }
  return {
    dispose() { disposed = true; return stop(); },
    command: {
      name: 'ops',
      description: '打开指挥部 · DSH Ops Kit 本机面板（离线）',
      recordInput: false,
      handler: async ({rawInput = '', signal, attachments}) => {
        if (disposed || signal?.aborted) return {kind:'error', text:'面板操作已取消'};
        if (attachments?.length || !['','stop'].includes(rawInput.trim())) {
          return {kind:'error', text:'用 /ops 打开指挥部，用 /ops stop 关闭。无需发送附件或账号信息。'};
        }
        if (rawInput.trim() === 'stop') {
          await stop();
          return {kind:'success', text:'插件的本机面板已停止，进度保留。'};
        }
        if (Number(process.versions.node.split('.')[0]) < 24) {
          return {kind:'error', text:'宿主需要 Node.js 24+。也可以用外部 Node.js 24+ 运行 dsh-ops-kit --open。'};
        }
        try {
          if (!server?.listening) {
            pending ??= startPreview().finally(() => { pending = undefined; });
            await pending;
          }
          if (disposed || signal?.aborted || !server?.listening) return {kind:'error',text:'面板操作已取消'};
          const port = server.address().port;
          const ok = await open(port).catch(() => false);
          return {kind:'success', text:(ok ? '指挥部 · 本地模拟 ' : '请在本机浏览器打开 ') +
            'http://127.0.0.1:' + port + '/  ·  /ops stop 停止服务'};
        } catch (error) {
          return {kind:'error',text:error.code === 'EADDRINUSE' ?
            '面板端口已占用。请检查已开的工作台或更换 PANEL_PORT，未打开其他服务。' :
            '指挥部启动失败，请检查宿主的 Node.js 24、SQLite 支持与数据目录权限。'};
        }
      }
    }
  };
}
