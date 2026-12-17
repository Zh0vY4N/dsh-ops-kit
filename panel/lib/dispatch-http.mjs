import fs from 'node:fs';
import path from 'node:path';
import { openQueue } from './dispatch.mjs';
import { InputError, requireInput } from './brief.mjs';
import { deepseek, trialStatus } from './deepseek.mjs';
import { guard } from './runtime.mjs';

export function storage(folder) {
  fs.mkdirSync(folder, {recursive: true, mode: 0o700});
  const canonical = fs.realpathSync(folder);
  if (path.relative(canonical, folder)) throw new Error('请使用独立且未重定向的数据目录');
  const file = path.join(canonical, 'queue.sqlite');
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const stat = fs.lstatSync(file + suffix, {throwIfNoEntry: false});
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('队列文件已重定向');
  }
  return file;
}

async function body(req) {
  requireInput(/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '') &&
    req.headers['x-panel'] === 'dispatch', '请从本机面板操作');
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    requireInput(length <= 128 * 1024, '内容过长，请拆成更小的任务');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new InputError('无法识别的请求'); }
}

export async function dispatcher(server, folder, subscription) {
  let stalled = false, realExecutor = null;
  const requested = subscription && process.env.DSH_OPS_SUBSCRIPTION === '1' && process.env.DSH_OPS_DUAL === '1';
  const initial = requested ? trialStatus(folder) : null;
  const allowDual = initial?.reason === '' || initial?.exhausted === true;
  const trial = () => allowDual ? trialStatus(folder) : initial;
  if (subscription && process.env.DSH_OPS_SUBSCRIPTION === '1') {
    const { codex } = await import('./codex.mjs');
    const { dsh } = await import('./dsh.mjs');
    const base = path.join(folder, 'sessions');
    realExecutor = ({ executor, ...args }) => {
      requireInput(executor === 'codex' || executor === 'dsh', '没有匹配的订阅执行器');
      if (args.dual === true) {
        guard(allowDual, '独立协作尚未启用');
        const status = trial();
        // 最后一笔预留用尽时，允许 Codex 继续核对已有回执。其余异常立即停止。
        guard(!status.reason || (executor === 'codex' && status.exhausted), status.reason);
        if (executor === 'dsh') return deepseek({ ...args, base });
      }
      guard(!args.provider && args.route !== 'deepseek-account', '不允许在执行通道间回退');
      return (executor === 'codex' ? codex : dsh)({ ...args, base });
    };
  }
  const queue = openQueue(storage(folder), { realExecutor, allowDual });
  function withTrial(result) {
    if (!requested || !result.executors) return result;
    const status = trial();
    const executors = { ...result.executors };
    if (status.reason) delete executors.dual;
    return { ...result, executors, trial: status };
  }
  // 只有监听成功后才允许调度，包括重启前遗留的任务。
  let timer;
  server.once('listening', () => {
    timer = setInterval(() => {
      try { queue.tick(); stalled = false; }
      catch { stalled = true; }
    }, 950);
    timer.unref();
  });
  server.once('close', () => { clearInterval(timer); queue.close(); });
  return async (req, url, send) => {
    const reply = (status, data) => send(status, JSON.stringify(data));
    try {
      if (req.method === 'POST') {
        const input = await body(req);
        if (input?.executor === 'dual' || input?.confirmRecharge === true) {
          if (!['cancel', 'pause', 'status', 'retireMemory'].includes(input.action)) {
            const status = trial();
            requireInput(allowDual && !status?.reason, status?.reason || '独立协作尚未启用');
          }
        }
        return reply(200, withTrial(queue.command(input)));
      }
      requireInput(req.method === 'GET', '不支持此操作');
      const num = name => url.searchParams.has(name) ? Number(url.searchParams.get(name)) : undefined;
      const id = num('id');
      if (url.searchParams.has('event')) return reply(200, { ok: true, event: queue.evidence(id, num('event')) });
      const result = queue.snapshot({ id, before: num('before'), older: num('older') });
      return reply(200, { ...withTrial(result), stalled });
    } catch (err) {
      if (err instanceof InputError) return reply(400, { ok: false, reason: err.message });
      return reply(200, { ok: false, reason: '队列读写失败，请检查磁盘和目录权限，原进度保留' });
    }
  };
}
