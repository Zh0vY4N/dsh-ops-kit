// 在专用 DSH_HOME 启动真实 SDK 会话。通过 IPC 向父进程请求一次订阅推理，禁止调用钱包。
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { models, codex } from './codex.mjs';
import { Gate, guard, localPath, requireSubscription, rpc, workspace } from './runtime.mjs';

function installation() {
  const reason = '请将 DSH_OPS_DSH_DIR 指向本机 @deepseek-ai/dsh 0.2.0-rc.2 包目录';
  try {
    const pkg = localPath(process.env.DSH_OPS_DSH_DIR, reason);
    const manifest = localPath(path.join(pkg, 'package.json'), reason, false);
    const { name, version } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    guard(name === '@deepseek-ai/dsh' && version === '0.2.0-rc.2', reason);
    return {
      entry: localPath(path.join(pkg, 'lib/bin.js'), reason, false),
      llm: localPath(path.join(pkg, 'node_modules/@deepseek-ai/dsh-llm/lib/index.js'), reason, false)
    };
  } catch { throw new Gate(reason); }
}

export async function dsh(options, infer = codex) {
  requireSubscription();
  const { signal, base, prompt } = options;
  const route = options.route ?? 'auto';
  guard(Object.hasOwn(models, route), '所选模型没有仅订阅通道');
  guard(infer === codex, 'DSH 仅可使用已核实的 Codex 订阅通道');
  guard(typeof prompt === 'string' && prompt.trim() && typeof options.authorize === 'function' &&
    !options.probe, '缺少本轮任务或派发许可');
  signal.throwIfAborted();
  const { entry, llm } = installation();
  const work = workspace(base);
  const { dir, env } = work;
  const model = models[route][0];
  const sessionId = randomUUID();
  env.DSH_HOME = path.join(dir, 'home');
  env.DSH_SYSTEM_PROMPT = '仅处理本轮合成文本，不使用工具。';
  env.DSH_OPS_MODEL = model;
  env.DSH_OPS_LLM = llm;
  const overlay = path.join(dir, 'session.yml');
  const plugin = new URL('./dsh-provider.mjs', import.meta.url).href;
  const disabled = ['llm-deepseek', 'persistent-pwsh', 'persistent-bash', 'terminal-pwsh', 'terminal-bash',
    'pty', 'subprocess', 'llm-retry'];
  try {
    fs.writeFileSync(overlay, disabled.map(id => '- id: ' + id + '\n  disabled: true\n').join('') +
      '- insert:\n    - id: ops-kit-subscription\n      name: ' + JSON.stringify(plugin) + '\n', { flag: 'wx' });
  } catch {
    work.cleanup();
    throw new Gate('DSH 独立会话配置写入失败');
  }
  const peer = rpc(process.execPath, [entry, '--profile', 'sdk-minimal', '--patch', overlay], work, signal, true);
  const child = new AbortController();
  try {
    const init = await peer.call('initialize', { cwd: dir, provider: 'ops-kit-subscription', model, maxTokens: 2048 });
    guard(init?.serverInfo?.name === 'deepseek-harness-sdk-runtime', '未识别的 DSH SDK');
    let received = false, reply, finish, fail, ready, accepted = false, completed = false;
    const done = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
    const input = new Promise(resolve => { ready = resolve; });
    done.catch(() => {});
    peer.child.on('message', message => {
      if (received || message?.type !== 'prompt' || message.text !== prompt) {
        child.abort();
        return fail(new Gate('DSH 上下文与本轮请求不一致'));
      }
      received = true;
      ready();
    });
    peer.on((method, p) => {
      if (p?.sessionId !== sessionId) return;
      if (method === 'session.event' && p.event.type === 'assistant/message') {
        const { message, usage } = p.event.data;
        guard(!accepted && reply && message?.source?.provider === 'ops-kit-subscription' &&
          message.source.model === model && message.content?.length === 1 && message.content[0]?.text === reply.answer &&
          usage?.totalTokens === reply.usage.total, 'DSH 回执、状态或用量不匹配');
        accepted = true;
      }
      if (method === 'session.event' && p.event.type === 'turn/end') {
        completed = p.event.data.reason?.kind === 'completed';
        if (!completed) fail(new Gate('DSH 会话未正常完成'));
      }
      if (method === 'session.status' && p.status === 'idle' && reply) {
        if (accepted && completed) finish();
        else fail(new Gate('DSH 回执、状态或用量不匹配'));
      }
    });
    // 既要 SDK 确认接收，也要插件逐字返回本轮输入。任一确认失败都不发起推理。
    const ack = await Promise.race([done, peer.call('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text: prompt }] })]);
    guard(ack?.messageId, 'DSH 未接收本轮任务');
    await Promise.race([done, peer.dead, input]);
    const combined = AbortSignal.any([signal, child.signal]);
    combined.throwIfAborted();
    reply = await Promise.race([done, peer.dead, infer({ ...options, signal: combined })]);
    combined.throwIfAborted();
    peer.child.send({ type: 'answer', answer: reply.answer, usage: reply.usage }, err => {
      if (err) fail(new Gate('DSH 未能接收回复'));
    });
    await Promise.race([done, peer.dead]);
    return { ...reply, dshSession: sessionId.slice(0, 8) };
  } finally { child.abort(); peer.stop(); }
}
