// 所有请求仅发往进程内的回环服务器。独立测试库与演示不读取用户配置。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { setImmediate as flush, setTimeout as sleep } from 'node:timers/promises';
import { start } from '../panel/serve.mjs';
import { openQueue } from '../panel/lib/dispatch.mjs';
import { Gate } from '../panel/lib/runtime.mjs';
import { tempRoot } from './fixtures.mjs';

const temporary = realpathSync(tempRoot());
const create = (text, opts = {}) => ({ key: randomUUID(), action: 'create', text, ...opts });
const control = (id, action, opts = {}) => ({ key: randomUUID(), id, action, ...opts });
async function testHttp() {
  await assert.rejects(start({ port: 0, dataDir: 'relative', subscription: false }), /DSH_OPS_DATA/);
  await assert.rejects(start({ port: 0, dataDir: import.meta.dirname, subscription: false }), /目录/);
  const server = await start({ port: 0, dataDir: temporary, subscription: false });
  try {
    assert.equal(server.address().address, '127.0.0.1');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const endpoint = origin + '/api/dispatch';
    const post = async (payload, overrides = {}) => fetch(endpoint, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-panel': 'dispatch', ...overrides },
      body: JSON.stringify(payload)
    });
    const snapshot = async (params = '') => (await fetch(endpoint + params)).json();
    const home = await fetch(origin);
    assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    const html = await home.text();
    for (const id of ['example', 'request', 'send', 'queue', 'limits', 'flowBoard', 'activity', 'evidence']) {
      assert.ok(html.includes('id="' + id + '"'));
    }
    assert.match(html, /data-view="studio"/);
    // 竖向流程按 DOM 排列，模拟执行必须位于核对回执之前。
    assert.match(html, /id="flowInput".*id="flowContext".*id="simNode".*id="flowReview".*id="flowResult"/s);
    assert.doesNotMatch(html, /https?:\/\/(?!www.w3.org\/2000\/svg)/);
    for (const asset of ['dispatch.js', 'dispatch.css']) {
      const result = await fetch(origin + '/' + asset);
      assert.ok(result.ok && (await result.text()).length > 1000);
    }
    for (const target of ['lib/dispatch.mjs', 'queue.sqlite', 'serve.mjs', 'api/run']) {
      assert.equal((await fetch(origin + '/' + target)).status, 404);
    }
    const initial = await snapshot();
    assert.equal(initial.mode, 'simulation');
    assert.equal(initial.items.length, 0);
    const job = create('归纳反馈');
    assert.equal((await post(job, { origin: 'https://example.invalid' })).status, 403);
    assert.equal((await post(job, { 'x-panel': '' })).status, 400);
    assert.equal((await post(job, { 'content-type': 'text/plain' })).status, 400);
    for (const executor of ['codex', 'dsh', 'paid']) {
      assert.equal((await post(create('只应本地模拟', { executor }))).status, 400);
    }
    assert.equal((await snapshot()).items.length, 0);
    const { id } = await (await post(job)).json();
    assert.equal((await (await post(job)).json()).duplicate, true);
    assert.equal((await post({ ...job, text: '不可复用编号' })).status, 400);
    let data;
    for (let i = 0; i < 75; i++) {
      data = await snapshot();
      if (data.job.terminal) break;
      await sleep(100);
    }
    assert.equal(data.job.state, 'done');
    assert.equal(data.items.length, 1);
    assert.equal(data.costs.modelCalls, 0);
    const proof = await snapshot('?id=' + id + '&event=' + data.job.progress.proof);
    assert.equal(proof.event.data.passed, true);
    assert.equal((await fetch(endpoint + '?id=' + (id + 1) + '&event=' + data.job.progress.proof)).status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

function testRestartAndLimits() {
  const filename = path.join(temporary, 'restart.sqlite');
  let queue = openQueue(filename);
  try {
    const { id } = queue.command(create('提取要点\n起草简报', { budget: 1, limit: 1024, files: 'sample.txt | 样例' }));
    const dependent = queue.command(create('跟进简报', { after: id })).id;
    for (let i = 0; i < 7; i++) queue.tick();
    const blocked = queue.snapshot({ id }).job;
    assert.equal(blocked.state, 'blocked');
    assert.equal(blocked.verified, 1);
    assert.equal(blocked.used, 1);
    assert.equal(queue.snapshot({ id: dependent }).job.used, 0);
    const proof = blocked.progress.proof;
    queue.command(control(id, 'say', { revision: blocked.revision, text: '更正：控制在两句以内' }));
    assert.throws(() => queue.command(control(id, 'update', { revision: blocked.revision, budget: 3 })), /要求已更新/);
    queue.command(control(id, 'update', { revision: blocked.revision + 1, budget: 2 }));
    queue.close();
    queue = openQueue(filename);
    assert.equal(queue.snapshot({ id }).job.state, 'blocked');
    queue.command(control(id, 'resume'));
    for (let i = 0; i < 8; i++) queue.tick();
    const done = queue.snapshot({ id }).job;
    assert.equal(done.state, 'done');
    assert.equal(done.used, 2);
    assert.equal(done.steps[0].verifiedAt, proof);
    assert.equal(queue.evidence(id, done.steps[1].artifact).data.request.latest, '控制在两句以内');
    assert.equal(queue.snapshot({ id: dependent }).job.state, 'done');
    for (const config of [{ budget: null }, { budget: 0 }, { totalLimit: 0 }]) {
      const { id } = queue.command(create('无预算时停派', config));
      queue.tick();
      queue.tick();
      const stopped = queue.snapshot({ id }).job;
      assert.equal(stopped.state, 'blocked');
      assert.equal(stopped.attempts, 0);
    }
    assert.throws(() => queue.command(create('拒绝路径', { files: '../sample.txt | 样例' })), /相对文件名/);
    const masked = queue.command(create('示例：password=' + 'redact-this-example'));
    assert.doesNotMatch(JSON.stringify(queue.snapshot({ id: masked.id })), /redact-this-example/);
  } finally { queue.close(); }
}

function testLongQueue() {
  let now = 0;
  const queue = openQueue(':memory:', { now: () => now });
  try {
    const lines = Array.from({ length: 200 }, (_, i) => '整理第 ' + (i + 1) + ' 组反馈').join('\n');
    const { id } = queue.command(create(lines, { scenario: 'fix', budget: 201, limit: 1024 }));
    const limited = queue.command(create('模拟持续限流', { scenario: 'busy', retries: 2 })).id;
    queue.tick();
    queue.command(control(id, 'pause'));
    for (let i = 0; i < 20; i++) { now += 1000; queue.tick(); }
    assert.equal(queue.snapshot({ id }).job.used, 0);
    const failed = queue.snapshot({ id: limited }).job;
    assert.equal(failed.state, 'failed');
    assert.equal(failed.attempts, 3);
    assert.equal(failed.used, 0);
    queue.command(control(id, 'resume'));
    for (let i = 0; i < 610; i++) { now += 1000; queue.tick(); }
    const { job, costs } = queue.snapshot({ id });
    assert.equal(job.verified, 200);
    assert.equal(job.used, 201);
    assert.ok(job.context.session > 1);
    assert.ok(job.context.peak <= job.config.limit);
    assert.ok(queue.evidence(id, job.steps[0].artifact).data.output.repairedFrom);
    assert.equal(costs.modelCalls, 0);
  } finally { queue.close(); }
}

// 仅注入内存函数，复核真实分支的预留、超支和未知回执保护，不加载任何订阅适配器。
async function testSessionAccounting() {
  let calls = 0;
  const queue = openQueue(':memory:', {
    realExecutor: async ({ prompt, authorize }) => {
      calls++;
      authorize({ quota: { checked: Date.now() } });
      if (calls > 1) throw new Error('模拟回执中断');
      const { receipt } = JSON.parse(prompt.split('\n').at(-1));
      return { answer: JSON.stringify({ receipt, status: 'done', result: '37' }),
        usage: { input: 18000, cached: 1200, output: 20, total: 18020 } };
    }
  });
  const advance = async () => { for (let i = 0; i < 5; i++) { queue.tick(); await flush(); } };
  try {
    const small = queue.command(create('输入预留不足', { executor: 'codex', tokenLimit: 2048 })).id;
    await advance();
    assert.equal(queue.snapshot({ id: small }).job.state, 'blocked');
    assert.equal(calls, 0);
    const { id } = queue.command(create('计算 20 + 17\n核对', { executor: 'dsh', acceptance: '结果等于：37' }));
    await advance();
    assert.equal(queue.snapshot({ id }).job.state, 'blocked');
    assert.equal(queue.snapshot({ id }).costs.totalTokens, 18020);
    assert.throws(() => queue.command(control(id, 'resume')), /token/);
    assert.equal(calls, 1);
    const lost = queue.command(create('未知结果不可重发', { executor: 'codex' })).id;
    await advance();
    assert.equal(queue.snapshot({ id: lost }).job.uncertain, true);
    assert.throws(() => queue.command(control(lost, 'resume')), /不能重复/);
    assert.equal(queue.snapshot().costs.unconfirmed, 1);
    assert.equal(calls, 2);
  } finally { queue.close(); }
}

async function testQuotaAndInterruption() {
  let now = 1000, checks = 0;
  const filename = path.join(temporary, 'interruption.sqlite');
  const options = {
    now: () => now,
    realExecutor: async ({ authorize }) => {
      checks++;
      if (checks === 1) throw new Gate('保留线', 5000, { checked: now, short: 95 });
      authorize({ quota: { checked: now, short: 2 } });
      return new Promise(() => {});
    }
  };
  let queue = openQueue(filename, options);
  const advance = async () => { for (let i = 0; i < 4; i++) { queue.tick(); await flush(); } };
  try {
    const { id } = queue.command(create('额度重查', { executor: 'codex' }));
    await advance();
    assert.equal(queue.snapshot().job.state, 'waiting');
    assert.equal(queue.snapshot().job.lastQuota.short, 95);
    assert.equal(queue.snapshot().job.used, 0);
    queue.close();
    queue = openQueue(filename, { now: () => now });
    assert.equal(queue.snapshot().mode, 'simulation');
    // 旧订阅任务处于等待窗口时，模拟模式的文字不能混入下一次真实请求。
    for (const change of [
      control(id, 'say', { revision: 1, text: '补充：本地笔记' }),
      control(id, 'say', { revision: 1, text: '更正：本地笔记' }),
      control(id, 'update', { revision: 1, additions: ['本地笔记'] })
    ]) assert.throws(() => queue.command(change), /模拟期间/);
    assert.equal(queue.snapshot().job.revision, 1);
    assert.doesNotMatch(JSON.stringify(queue.snapshot()), /本地笔记/);
    queue.command(control(id, 'pause'));
    assert.throws(() => queue.command(control(id, 'resume')), /模拟期间/);
    queue.close();
    queue = openQueue(filename, options);
    queue.command(control(id, 'resume'));
    now = 4999;
    await advance();
    assert.equal(checks, 1);
    now = 5000;
    await advance();
    assert.equal(checks, 2);
    assert.equal(queue.snapshot().job.lastQuota.short, 2);
    assert.equal(queue.snapshot().job.sent, true);
    queue.close();
    queue = openQueue(filename, { now: () => now });
    now += 140000;
    await advance();
    assert.equal(queue.snapshot().job.state, 'blocked');
    assert.equal(queue.snapshot().job.uncertain, true);
    queue.close();
    queue = openQueue(filename, options);
    await advance();
    assert.throws(() => queue.command(control(id, 'resume')), /不能重复/);
    assert.equal(checks, 2);
    assert.equal(queue.snapshot().costs.modelCalls, 1);
  } finally { queue.close(); }
}

await testHttp();
testRestartAndLimits();
testLongQueue();
await testSessionAccounting();
await testQuotaAndInterruption();
console.log('工作台通过 · 回环接口、离线模拟、断点恢复、200 步调度、上下文轮换、停派与回执保护。未调用真实模型。');
