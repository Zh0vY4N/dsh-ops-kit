// 离线回归。所有客户端和目录均用内存替身，绝不启动真实模型或访问登录目录。
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mock } from 'node:test';
import { codex, models, subscription, watermark, verifyThread, verifyConfig } from '../panel/lib/codex.mjs';
import { dsh } from '../panel/lib/dsh.mjs';
import { Gate, workspace } from '../panel/lib/runtime.mjs';

const fixed = 1700000000000;
const account = { type: 'chatgpt', planType: 'plus' };
const [model, effort] = models.auto;
const prompt = '把蓝色和绿色分别写一行。';
const answer = '蓝色\n绿色';
const usage = { inputTokens: 17, cachedInputTokens: 3, outputTokens: 6, totalTokens: 23 };
const thread = {
  modelProvider: 'openai', model, reasoningEffort: effort, serviceTier: 'default',
  runtimeWorkspaceRoots: [], approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false },
  instructionSources: [], cwd: 'isolated', thread: { id: 'synthetic', cwd: 'isolated', ephemeral: true, turns: [], environments: [] }
};
const config = {
  config: { model_provider: 'openai', forced_login_method: 'chatgpt', web_search: 'disabled',
    instructions: null, developer_instructions: null },
  layers: [{ name: { type: 'sessionFlags' }, config: {} }]
};

function quota(now = fixed) {
  const rateLimits = {
    planType: 'plus', limitId: 'codex', spendControlReached: false, individualLimit: null, rateLimitReachedType: null,
    credits: { hasCredits: false, unlimited: false, balance: '0.00' },
    primary: { usedPercent: 11, resetsAt: Math.floor(now / 1000) + 16000, windowDurationMins: 300 },
    secondary: { usedPercent: 22, resetsAt: Math.floor(now / 1000) + 600000, windowDurationMins: 10080 }
  };
  return { accountId: 'synthetic', ordinaryUsageAllowed: true, rateLimits,
    rateLimitsByLimitId: { codex: structuredClone(rateLimits) } };
}

function denyCases(value, check, mutations) {
  for (const mutate of mutations) {
    const data = structuredClone(value);
    mutate(data);
    assert.throws(() => check(data), error => error instanceof Gate && !error.retryAt, String(mutate));
  }
}

assert.equal(watermark, 95);
assert.throws(() => workspace('relative'), Gate);
const good = quota();
good.rateLimitsByLimitId.codex.primary.usedPercent = 94;
assert.deepEqual(subscription(account, good, fixed), {
  checked: fixed, short: 94, week: 22, shortReset: fixed + 16000000, weekReset: fixed + 600000000
});
for (const type of ['apiKey', 'amazonBedrock', 'unknown']) {
  assert.throws(() => subscription({ type, planType: 'plus' }, good, fixed), Gate);
}
const full = quota();
full.rateLimits.primary.usedPercent = 95;
full.rateLimitsByLimitId.codex.secondary.usedPercent = 98;
assert.throws(() => subscription(account, full, fixed), e => e instanceof Gate && e.quota.short === 95 &&
  e.quota.week === 98 && e.retryAt === fixed + 600005000);
assert.throws(() => subscription(account, full, fixed + 600005000), e => e instanceof Gate && !e.retryAt);
const lite = { type: 'chatgpt', planType: 'prolite' };
const weekly = quota();
for (const item of [weekly.rateLimits, weekly.rateLimitsByLimitId.codex]) {
  item.planType = lite.planType;
  item.primary = item.secondary;
  item.secondary = null;
}
assert.equal(subscription(lite, weekly, fixed).short, null);
delete weekly.rateLimits.secondary;
assert.throws(() => subscription(lite, weekly, fixed), Gate);

denyCases(good, data => subscription(account, data, fixed), [
  x => { x.ordinaryUsageAllowed = null; }, x => { x.ordinaryUsageAllowed = false; },
  x => { delete x.accountId; }, x => { x.accountId = ' '; }, x => { delete x.rateLimitsByLimitId.codex; },
  x => { x.rateLimitsByLimitId.extra = {}; }, x => { x.rateLimits.spendControlReached = true; },
  x => { x.rateLimitsByLimitId.codex.individualLimit = {}; }, x => { delete x.rateLimits.individualLimit; },
  x => { x.rateLimits.rateLimitReachedType = 'unknown'; }, x => { x.rateLimitsByLimitId.codex.planType = 'free'; },
  x => { x.rateLimits.primary.resetsAt = fixed / 1000; }, x => { x.rateLimits.secondary.usedPercent = -1; },
  x => { x.rateLimits.secondary.usedPercent = 101; }, x => { x.rateLimits.primary.windowDurationMins = 1; },
  x => { delete x.rateLimits.credits; }, x => { x.rateLimitsByLimitId.codex.credits.hasCredits = true; },
  x => { x.rateLimits.credits.unlimited = true; }, x => { x.rateLimits.credits.balance = '0.01'; },
  x => { x.rateLimitsByLimitId.codex.credits.balance = null; }
]);
verifyConfig(config);
denyCases(config, verifyConfig, [
  x => { x.config.model_provider = 'unknown'; }, x => { x.config.forced_login_method = 'api'; },
  x => { x.config.instructions = 'external'; }, x => { x.config.web_search = 'live'; },
  x => { x.layers.push({ name: { type: 'project' }, config: { hooks: {} } }); }, x => { delete x.layers; }
]);
verifyThread(thread, model, effort, 'isolated');
denyCases(thread, x => verifyThread(x, model, effort, 'isolated'), [
  x => { x.instructionSources.push('AGENTS.md'); }, x => { x.thread.ephemeral = false; },
  x => { x.thread.environments.push({}); }, x => { x.thread.turns.push({}); }, x => { x.runtimeWorkspaceRoots.push('other'); },
  x => { x.sandbox.networkAccess = true; }, x => { delete x.sandbox.networkAccess; }, x => { x.sandbox.type = 'workspaceWrite'; },
  x => { x.approvalPolicy = 'on-request'; }, x => { x.serviceTier = 'other'; }, x => { x.model = 'unknown'; },
  x => { x.thread.cwd = 'other'; }
]);

// 走真实的适配器和管道解析逻辑，只替换操作系统边界。
const root = path.resolve('synthetic-installation');
const base = path.join(root, 'sessions');
const exe = path.join(root, process.platform === 'win32' ? 'codex.exe' : 'codex');
const home = path.join(root, 'login');
const pkg = path.join(root, 'sdk');
const params = { base, prompt, authorize: () => { permits++; }, signal: AbortSignal.timeout(8000) };
let permits = 0, turns = 0, sessions = 0, cleaned = 0, scenario = '';
const profiles = new Set();
const children = [];
function syntheticProcess(bin, args, { cwd, env, shell }) {
  const sdk = bin === process.execPath;
  assert.equal(shell, false);
  assert.equal(bin, sdk ? process.execPath : exe);
  assert.equal(env.HOME, cwd);
  assert.equal(env.USERPROFILE, cwd);
  assert.equal(env.CODEX_HOME, sdk ? undefined : home);
  assert.equal(env.DSH_HOME, sdk ? path.join(cwd, 'home') : undefined);
  for (const key of ['NODE_OPTIONS', 'DSH_OPS_SUBSCRIPTION', 'DSH_OPS_CODEX_HOME', 'DSH_OPS_DSH_DIR', 'SYNTHETIC_CANARY']) {
    assert.equal(env[key], undefined);
  }
  assert.equal(profiles.has(cwd), false);
  profiles.add(cwd);
  assert.ok(!JSON.stringify(args).includes(prompt));
  if (sdk) assert.ok(args.includes('sdk-minimal'));
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null });
  children.push(child);
  child.kill = () => { child.killed = true; child.stdout.end(); child.emit('close'); };
  const write = payload => !child.killed && child.stdout.write(JSON.stringify(payload) + '\n');
  const event = (method, params) => write({ method, params });
  let sessionId;
  child.send = (data, ack) => {
    assert.equal(data.answer, answer);
    ack(null);
    const notify = (type, data) => event('session.event', { sessionId, event: { type, data } });
    notify('assistant/message', { message: { source: { model, provider: 'ops-kit-subscription' },
      content: [{ type: 'text', text: answer }] }, usage: { totalTokens: scenario === 'bad-receipt' ? 0 : data.usage.total } });
    notify('turn/end', { reason: { kind: 'completed' } });
    event('session.status', { sessionId, status: 'idle' });
  };
  child.stdin.on('data', line => {
    const { method, id, params } = JSON.parse(line);
    const respond = result => write({ id, result });
    switch (method) {
      case 'initialize': return respond(sdk ? { serverInfo: { name: 'deepseek-harness-sdk-runtime' } } : { codexHome: home });
      case 'initialized': return;
      case 'session/prompt':
        sessionId = params.sessionId;
        respond({ messageId: scenario === 'bad-ack' ? null : 'synthetic' });
        child.emit('message', { type: 'prompt', text: scenario === 'history' ? 'other text' : params.contentBlocks[0].text });
        if (scenario === 'duplicate') child.emit('message', { type: 'prompt', text: prompt });
        return;
      case 'config/read': return respond(config);
      case 'account/read': return respond({ account });
      case 'model/list': return respond({ data: scenario === 'model' ? [] : [{ model, supportedReasoningEfforts: [{ reasoningEffort: effort }] }] });
      case 'thread/start':
        if (scenario === 'pipe-error') return child.stdout.emit('error', new Error('synthetic'));
        assert.equal(params.allowProviderModelFallback, false);
        assert.deepEqual(params.environments, []);
        assert.equal(params.ephemeral, true);
        return respond({ ...thread, cwd, thread: { ...thread.thread, cwd } });
      case 'skills/list':
        return respond({ data: [{ cwd, errors: [], skills: [{ scope: scenario === 'plugin' ? 'repo' : 'system', pluginId: null }] }] });
      case 'mcpServerStatus/list':
        return respond({ data: [{ runtimeStatus: scenario === 'mcp' ? 'connected' : 'disabled' }], nextCursor: null });
      case 'account/rateLimits/read': {
        const data = quota(Date.now());
        if (scenario === 'paid') data.rateLimits.credits.balance = '1';
        return respond(data);
      }
      case 'turn/start': {
        turns++;
        assert.equal(turns, permits);
        assert.deepEqual(params.additionalContext, {});
        assert.deepEqual(params.sandboxPolicy, { type: 'readOnly', networkAccess: false });
        assert.deepEqual(params.input, [{ type: 'text', text: prompt, text_elements: [] }]);
        const meta = { threadId: thread.thread.id, turnId: 'turn' };
        respond({ turn: { id: meta.turnId } });
        if (scenario === 'rerouted') return event('model/rerouted', meta);
        if (scenario === 'permission') return write({ id: 999, method: 'permission' });
        event('item/completed', { ...meta, item: { type: 'agentMessage', text: answer } });
        if (scenario !== 'no-usage') event('thread/tokenUsage/updated', { ...meta, tokenUsage: { total: usage } });
        return event('turn/completed', { ...meta, turn: { id: meta.turnId, status: 'completed' } });
      }
      default: assert.fail(method);
    }
  });
  return child;
}

const env = process.env;
try {
  process.env = { DSH_OPS_CODEX_BIN: exe, DSH_OPS_CODEX_HOME: home, DSH_OPS_DSH_DIR: pkg, SYNTHETIC_CANARY: 'blocked' };
  mock.method(childProcess, 'spawn', syntheticProcess);
  syncBuiltinESMExports();
  mock.method(fs, 'realpathSync', p => p);
  mock.method(fs, 'existsSync', () => true);
  mock.method(fs, 'lstatSync', p => ({ isDirectory: () => p !== exe, isFile: () => true, ino: 1n, dev: 1n }));
  mock.method(fs, 'mkdirSync', p => assert.equal(p, base));
  mock.method(fs, 'mkdtempSync', prefix => prefix + (++sessions));
  mock.method(fs, 'readdirSync', p => {
    if (p === path.join(home, 'skills')) return [{ name: '.system', isDirectory: () => true }];
    assert.equal(p, home);
    return [{ name: scenario === 'rules' ? 'AGENTS.md' : 'skills', isSymbolicLink: () => false }];
  });
  mock.method(fs, 'readFileSync', p => {
    assert.equal(p, path.join(pkg, 'package.json'));
    return JSON.stringify({ name: '@deepseek-ai/dsh', version: scenario === 'old-sdk' ? 'unknown' : '0.2.0-rc.2' });
  });
  mock.method(fs, 'writeFileSync', (p, text) => {
    assert.equal(path.basename(p), 'session.yml');
    assert.match(text, /llm-deepseek\n  disabled: true/);
    assert.match(text, /llm-retry\n  disabled: true/);
  });
  mock.method(fs, 'rmSync', p => { assert.ok(profiles.has(p)); cleaned++; });
  await assert.rejects(codex(params), /默认关闭/);
  await assert.rejects(dsh(params), /默认关闭/);
  process.env.DSH_OPS_SUBSCRIPTION = '1';
  await assert.rejects(codex({ ...params, route: 'other' }), Gate);
  await assert.rejects(dsh(params, () => {}), Gate);
  assert.equal(sessions, 0);
  for (scenario of ['paid', 'rules', 'model', 'plugin', 'mcp', 'pipe-error']) await assert.rejects(codex(params), Gate);
  for (scenario of ['history', 'old-sdk', 'bad-ack', 'duplicate']) await assert.rejects(dsh(params), Gate);
  scenario = '';
  await assert.rejects(codex({ ...params, authorize: async () => false }), Gate);
  const probe = await codex({ ...params, probe: true });
  assert.equal(probe.quota.week, 22);
  assert.equal(permits, 0);
  assert.equal(turns, 0);
  for (const run of [codex, dsh]) {
    const receipt = await run(params);
    assert.equal(receipt.answer, answer);
    assert.deepEqual(receipt.usage, { input: 17, cached: 3, output: 6, total: 23 });
    assert.equal(JSON.stringify(receipt).includes('synthetic'), false);
  }
  assert.equal(turns, 2);
  for (scenario of ['no-usage', 'permission', 'rerouted']) await assert.rejects(codex(params), Gate);
  scenario = 'bad-receipt';
  await assert.rejects(dsh(params), /回执/);
  assert.equal(turns, 6);
  assert.equal(permits, turns);
  assert.ok(children.every(child => child.killed));
  assert.equal(cleaned, sessions);
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  process.env = env;
}

// 直接加载 DSH 适配器插件，用内存基类和 IPC 回环检验插件边界。
const llm = path.join(root, 'synthetic-llm.mjs');
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === pathToFileURL(llm).href) {
      return { url: 'data:text/javascript,export%20class%20LlmAdapter%20%7B%7D', shortCircuit: true };
    }
    return next(specifier, context);
  }
});
const send = process.send;
try {
  let replies = 0;
  process.env = { DSH_OPS_LLM: llm, DSH_OPS_MODEL: model };
  process.send = data => {
    replies++;
    assert.deepEqual(data, { type: 'prompt', text: prompt });
    process.emit('message', { type: 'answer', answer, usage: { input: 17, cached: 3, output: 6, total: 23 } });
  };
  const plugin = await import('../panel/lib/dsh-provider.mjs');
  function adapter() {
    let value;
    plugin.apply({ llm: { registerAdapter(names, instance) {
      assert.deepEqual(names, ['ops-kit-subscription']);
      value = instance;
    } } });
    return value;
  }
  const user = { role: 'user', content: [{ type: 'text', text: prompt }] };
  const input = { messages: [user] };
  const instance = adapter();
  await assert.rejects(instance.resolveModel('other', model), /订阅模型/);
  await assert.rejects(instance.resolveModel(plugin.name, 'other'), /订阅模型/);
  assert.equal((await instance.resolveModel(plugin.name, model)).id, model);
  await assert.rejects(adapter().stream({ messages: [user, user] }).next(), /历史或附件/);
  await assert.rejects(adapter().stream({ messages: [{ role: 'assistant' }, user] }).next(), /历史或附件/);
  await assert.rejects(adapter().stream({ messages: [{ ...user, content: [{ type: 'image' }] }] }).next(), /历史或附件/);
  await assert.rejects(adapter().stream({ ...input, tools: [{}] }).next(), /纯文本/);
  const stream = instance.stream(input);
  assert.equal((await stream.next()).value.text, answer);
  assert.equal((await stream.next()).value.usage.totalTokens, 23);
  assert.equal((await stream.next()).value.reason.kind, 'stop');
  await assert.rejects(instance.stream(input).next(), /纯文本/);
  assert.equal(replies, 1);
} finally {
  hooks.deregister();
  if (send) process.send = send;
  else delete process.send;
  process.env = env;
}
console.log('[kit] PASS  订阅双视图、额度保留线、隔离会话、派发许可、DSH 回执与退出回收。全部使用离线替身。');
