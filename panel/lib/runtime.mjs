// 独立进程只继承系统必需的路径。消息只走管道，诊断不得带出登录状态、账号和请求原文。
import path from 'node:path';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';

export class Gate extends Error {
  constructor(reason, retryAt = 0, quota = null) {
    super(reason);
    this.retryAt = retryAt;
    this.quota = quota;
  }
}
export function guard(ok, message) { if (!ok) throw new Gate(message); }

export function requireSubscription() {
  guard(process.env.DSH_OPS_SUBSCRIPTION === '1', '真实订阅会话默认关闭');
}

// 只接受明确指定的本机绝对路径，拒绝网络共享、设备路径和重定向。
export function localPath(value, reason, directory = true) {
  guard(typeof value === 'string' && path.isAbsolute(value) &&
    (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(value)), reason);
  const target = path.resolve(value);
  try {
    const info = fs.lstatSync(target);
    guard((directory ? info.isDirectory() : info.isFile()) &&
      fs.realpathSync(target) === target && path.parse(target).root !== target, reason);
  } catch { throw new Gate(reason); }
  return target;
}

export function workspace(base) {
  const reason = '需要独立的本机绝对路径，执行目录不允许重定向';
  guard(typeof base === 'string' && path.isAbsolute(base) &&
    (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(base)), reason);
  base = path.resolve(base);
  let dir, created;
  try {
    // 创建目录前先核对已存在的父目录，避免沿链接在别处写入。
    let parent = base;
    while (!fs.existsSync(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent);
    guard(fs.realpathSync(parent) === parent, reason);
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    dir = fs.mkdtempSync(path.join(localPath(base, reason), 'session-'));
    created = fs.lstatSync(dir, { bigint: true });
  } catch { throw new Gate(reason); }
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  // 用绝对路径启动，不继承账户环境、全局配置路径、代理、密钥或 Node 启动参数。
  env.PATH = process.platform === 'win32' && env.SystemRoot ? path.join(env.SystemRoot, 'System32') : '';
  env.HOME = env.USERPROFILE = env.APPDATA = env.LOCALAPPDATA = dir;
  env.TMP = env.TEMP = env.TMPDIR = dir;
  // 只回收本次刚创建且身份没变的临时目录，遇到锁定或重定向则原地保留。
  function cleanup() {
    try {
      const current = fs.lstatSync(dir, { bigint: true });
      if (current.isDirectory() && current.ino === created.ino && current.dev === created.dev &&
          path.dirname(dir) === base && fs.realpathSync(dir) === dir) {
        fs.rmSync(dir, { recursive: true });
      }
    } catch { /* 文件仍被占用时不重试删除。 */ }
  }
  return { dir, env, cleanup };
}

export function rpc(exe, args, work, signal, channel = false) {
  signal.throwIfAborted();
  let child;
  try {
    child = spawn(exe, args, {
      cwd: work.dir, env: work.env, windowsHide: true, shell: false,
      stdio: ['pipe', 'pipe', 'ignore', ...(channel ? ['ipc'] : [])]
    });
  } catch {
    work.cleanup?.();
    throw new Gate('本机执行程序无法启动');
  }
  child.once('close', () => work.cleanup?.());
  const pending = new Map();
  let serial = 0, listener = () => {}, closed = false;
  let reject;
  const dead = new Promise((_, failure) => { reject = failure; });
  dead.catch(() => {});
  function stop(error) {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', abort);
    for (const p of pending.values()) p.reject(error);
    pending.clear();
    reject(error);
    child.stdin.end();
    if (child.exitCode === null && !child.killed) child.kill();
  }
  const abort = () => stop(new Gate('会话已取消或超时'));
  signal.addEventListener('abort', abort, { once: true });
  child.on('error', () => stop(new Gate('本机执行程序无法启动')));
  child.stdin.on('error', () => stop(new Gate('本机会话通信中断')));
  child.on('exit', () => stop(new Gate('独立执行进程已退出')));
  const lines = createInterface({ input: child.stdout });
  lines.on('error', () => stop(new Gate('独立会话输出管道中断')));
  lines.on('line', line => {
    if (closed) return;
    try {
      guard(line.length <= 4 * 1024 * 1024, '会话响应超限');
      const msg = JSON.parse(line);
      if (msg.method) {
        guard(msg.id == null, '独立会话请求了额外权限，已停止');
        listener(msg.method, msg.params);
      } else if (pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Gate(p.method + ' 未成功，未切换其他服务'));
        else p.resolve(msg.result);
      }
    } catch (err) { stop(err instanceof Gate ? err : new Gate('独立会话返回了不可识别的数据')); }
  });
  const write = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  return {
    child, dead, stop: () => stop(new Gate('会话结束')),
    on(fn) { listener = fn; },
    notify(method, params) { write({ method, params }); },
    call(method, params) {
      if (closed) return dead;
      return new Promise((resolve, reject) => {
        const id = ++serial;
        pending.set(id, { resolve, reject, method });
        write({ id, method, params });
      });
    }
  };
}
