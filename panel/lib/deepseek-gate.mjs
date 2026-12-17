// 只加载在受限的 SDK 子进程。登录、签名、余额读取由 DSH 官方插件处理。
// 不记录请求、认证头、模型思考或账号。IPC 仅传回金额、请求大小与摘要。
import { createHash } from 'node:crypto';
import path from 'node:path';
import { outputLimit, quote, freshness } from './deepseek-budget.mjs';
if (!process.send || !process.permission || process.permission.has('fs.write', path.dirname(process.cwd())) ||
    process.permission.has('child') || process.permission.has('worker')) throw Error('隔离条件不符');
const floor = Number(process.env.DSH_OPS_FLOOR), expires = Number(process.env.DSH_OPS_EXPIRES);
if (!Number.isSafeInteger(floor) || floor <= 0 || !Number.isSafeInteger(expires) || Date.now() >= expires) {
  throw Error('缺少有效的 DeepSeek 价格和预算');
}
console.info = () => {};
const send = value => process.send(value);
const network = globalThis.fetch;
let issued = false, reads = 0, balance, checked;
const fail = reason => { send({ type: 'deny', reason }); throw Error('DSH 请求不在许可范围内'); };
globalThis.fetch = async (url, init) => {
  if (init?.redirect !== 'error') fail('redirect');
  if (url === 'https://platform.deepseek.com/api/v0/users/get_user_summary' && init.method === 'GET' &&
      !init.body && ++reads <= 2) {
    const response = await network(url, init);
    if (!response.ok) send({ type: 'balance-error', status: response.status });
    return response;
  }
  if (url !== 'https://api.deepseek.com/anthropic/v1/messages' || init.method !== 'POST' ||
      issued || reads !== 1 || !Number.isSafeInteger(balance)) fail('destination');
  issued = true;
  if (typeof init.body !== 'string' || Buffer.byteLength(init.body) > 8192) fail('size');
  if (balance - quote(Buffer.byteLength(init.body)) - 10000 < floor) fail('balance');
  const b = JSON.parse(init.body);
  if (b.model !== 'deepseek-flash' || b.max_tokens !== outputLimit || b.thinking?.type !== 'enabled' ||
      b.output_config?.effort !== 'high' || b.stream !== true) fail('model');
  if (Object.keys(b).some(k => !['model','max_tokens','stream','system','messages','thinking','output_config','tools'].includes(k)) ||
      (b.tools !== undefined && (!Array.isArray(b.tools) || b.tools.length)) ||
      b.system !== process.env.DSH_SYSTEM_PROMPT) fail('context');
  const m = b.messages?.[0], block = m?.content?.[0];
  if (!Array.isArray(b.messages) || b.messages.length !== 1 || m?.role !== 'user' ||
      !Array.isArray(m.content) || m.content.length !== 1 || Object.keys(m).some(k => !['role','content'].includes(k)) ||
      !block || Object.keys(block).some(k => !['type','text'].includes(k)) ||
      Object.keys(b.thinking).length !== 1 || Object.keys(b.output_config).length !== 1 ||
      block?.type !== 'text' || typeof block.text !== 'string' ||
      createHash('sha256').update(block.text).digest('hex') !== process.env.DSH_OPS_PROMPT_HASH) fail('prompt');
  const permit = await new Promise(resolve => {
    process.once('message', resolve);
    send({type:'prepared', bytes:Buffer.byteLength(init.body)});
  });
  if (permit?.type !== 'permit' || !Number.isSafeInteger(permit.until) || Date.now() >= permit.until ||
      Date.now() < checked || Date.now() >= checked + freshness || Date.now() >= expires ||
      init.signal?.aborted) fail('permit');
  return network(url, init);
};

export const name = 'ops-kit-balance';
export const inject = ['deepseekAccount'];
export function apply(ctx) {
  process.on('message', async msg => {
    if (msg?.type !== 'balance') return;
    try {
      const result = await ctx.deepseekAccount.getBalance({
        version:'0.2.0-rc.2', locale:'zh-CN', timezoneOffsetSeconds:28800
      });
      const rows = result?.status === 'ready' && Array.isArray(result.value) ?
        result.value.filter(r => r.currency === 'CNY') : [];
      if (rows.length === 1 && typeof rows[0].balance === 'string' && /^\d{1,8}(?:\.\d{1,18})?$/.test(rows[0].balance)) {
        const [units, fraction = ''] = rows[0].balance.split('.');
        balance = Number(units)*1000000 + Number(fraction.slice(0,6).padEnd(6,'0'));
        checked = Date.now();
        return send({type:'balance', micros:balance});
      }
      send({type:'deny', reason:result == null ? 'login' : 'balance'});
    } catch { send({type:'deny', reason:'account'}); }
  });
  send({type:'ready'});
}
