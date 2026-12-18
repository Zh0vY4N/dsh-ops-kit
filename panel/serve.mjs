import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync, realpathSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { dispatcher } from './lib/dispatch-http.mjs';

const host = '127.0.0.1';
const panel = import.meta.dirname;
const assets = new Map([
  ['/index.html', 'text/html'], ['/dispatch.css', 'text/css'], ['/dispatch.js', 'text/javascript']
].map(([url, type]) => [url, { type, body: readFileSync(path.join(panel, url.slice(1))) }]));

function dataFolder(dir) {
  if (!path.isAbsolute(dir) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(dir))) {
    throw new Error('DSH_OPS_DATA 需要使用本机绝对路径');
  }
  const target = path.resolve(dir);
  let parent = target;
  while (!existsSync(parent) && path.dirname(parent) !== parent) parent = path.dirname(parent);
  const actual = path.resolve(realpathSync(parent), path.relative(parent, target));
  const relative = path.relative(path.dirname(panel), actual);
  if ((!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) ||
      path.relative(actual, target) || !path.relative(path.parse(actual).root, actual)) {
    throw new Error('请使用软件目录之外、未重定向的专用数据目录');
  }
  return target;
}

export async function start({
  port = Number(process.env.PANEL_PORT ?? 8799),
  dataDir = process.env.DSH_OPS_DATA ?? path.join(os.homedir(), '.dsh-ops-kit', 'panel'),
  subscription = process.env.DSH_OPS_SUBSCRIPTION === '1'
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PANEL_PORT 无效');
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 });
  const dispatch = await dispatcher(server, dataFolder(dataDir), subscription);
  server.on('request', async (req, res) => {
    const send = (code, body = '', type = 'application/json') => {
      res.writeHead(code, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
      });
      res.end(body);
    };
    try {
      const authority = host + ':' + server.address().port;
      const origin = 'http://' + authority;
      const headers = req.headers;
      if (headers.host !== authority || (headers.origin !== undefined && headers.origin !== origin) ||
          (req.method === 'POST' && headers.origin !== origin)) return send(403);
      const url = new URL(req.url, origin);
      if (url.origin !== origin) return send(403);
      if (url.pathname === '/api/dispatch') {
        if (req.method !== 'GET' && req.method !== 'POST') return send(405);
        return await dispatch(req, url, send);
      }
      if (req.method !== 'GET') return send(405);
      if (url.pathname === '/favicon.ico') return send(204);
      if (url.pathname === '/setup') return send(200, readFileSync(path.join(panel, '../docs/DEEPSEEK.md')), 'text/plain');
      const asset = assets.get(url.pathname === '/' ? '/index.html' : url.pathname);
      if (!asset) return send(404);
      send(200, asset.body, asset.type);
    } catch {
      if (!res.headersSent) send(400);
      else res.end();
    }
  });
  try {
    server.listen(port, host);
    await once(server, 'listening');
  } catch (error) {
    server.close();
    throw error;
  }
  return server;
}

export async function main({ open = false } = {}) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('DSH Ops Kit · 本机工作台\ndsh-ops-kit --open  打开离线面板\nnode panel/serve.mjs\nPANEL_PORT 端口（默认 8799）\nDSH_OPS_DATA 专用数据目录的绝对路径\n默认仅本地模拟。开通只读订阅会话前请阅读 README。');
    return;
  }
  try {
    const subscription = !open && process.env.DSH_OPS_SUBSCRIPTION === '1';
    const server = await start({ subscription });
    console.log('DSH Ops Kit · http://127.0.0.1:' + server.address().port + '/');
    console.log(subscription ? '已允许只读订阅会话，禁止自动付费' : '仅本地模拟，无模型请求');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
    if (open) {
      const { openBrowser } = await import('./open.mjs');
      if (!await openBrowser(server.address().port)) console.log('请用浏览器打开上面的本机地址。');
    }
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? '面板端口已占用，请调整 PANEL_PORT' :
      /^DSH_OPS_DATA|^PANEL_PORT|^请使用/.test(error.message) ? error.message : '工作台启动失败，请检查 Node 24 版本与数据目录权限。');
    process.exitCode = 1;
  }
}

if (import.meta.main ?? (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename)) await main();
