// 只通过本机 Codex 官方 stdio 协议使用登录中的 ChatGPT 订阅。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Gate, guard, localPath, requireSubscription, rpc, workspace } from './runtime.mjs';

const missing = '无法确认订阅内额度，已阻止派发';
const paid = '检测到额外余额或无法排除付费，已阻止派发';
export const watermark = 95;
export const models = {
  auto: ['gpt-6-luna', 'low'], astra: ['gpt-6.3-astra', 'xhigh'], max: ['gpt-6.3-astra', 'max']
};

// 同时核对服务端普通额度许可和主、分桶两个视图。时间到只允许重查，不能推断额度已恢复。
export function subscription(account, result, now = Date.now()) {
  guard(account?.type === 'chatgpt' && ['plus', 'pro', 'prolite'].includes(account.planType), '未核实当前 ChatGPT 订阅类型');
  guard(typeof result?.accountId === 'string' && result.accountId.trim() && result.ordinaryUsageAllowed === true, missing);
  const main = result.rateLimits, bucket = result.rateLimitsByLimitId?.codex;
  guard(main?.limitId === 'codex' && bucket && Object.keys(result.rateLimitsByLimitId).length === 1, missing);
  // 只接受已核对的窗口形态。单周方案必须由两个视图都明确返回 secondary=null。
  const weekly = account.planType === 'prolite' && main.secondary === null && bucket.secondary === null;
  const windows = [];
  for (const item of [main, bucket]) {
    guard(item.planType === account.planType && item.limitId === 'codex' && item.individualLimit === null && item.rateLimitReachedType === null &&
      item.spendControlReached === false, missing);
    const c = item.credits;
    guard(c?.hasCredits === false && c.unlimited === false && typeof c.balance === 'string' && /^0(?:\.0+)?$/.test(c.balance), paid);
    guard(weekly ? item.primary?.windowDurationMins === 10080 :
      item.primary?.windowDurationMins === 300 && item.secondary?.windowDurationMins === 10080, missing);
    for (const w of weekly ? [item.primary] : [item.primary, item.secondary]) {
      guard(Number.isInteger(w?.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 100 &&
        Number.isSafeInteger(w.resetsAt) && w.resetsAt * 1000 > now && w.resetsAt * 1000 < now + 32 * 86400000, missing);
      windows.push(w);
    }
  }
  const weeks = weekly ? windows : [main.secondary, bucket.secondary];
  const quota = { checked: now, short: weekly ? null : Math.max(main.primary.usedPercent, bucket.primary.usedPercent),
    week: Math.max(...weeks.map(w => w.usedPercent)),
    shortReset: weekly ? null : Math.max(main.primary.resetsAt, bucket.primary.resetsAt) * 1000,
    weekReset: Math.max(...weeks.map(w => w.resetsAt)) * 1000 };
  const full = windows.filter(w => w.usedPercent >= watermark);
  if (full.length) throw new Gate('订阅额度已到保留线，等待重查', Math.max(...full.map(w => w.resetsAt * 1000)) + 5000, quota);
  return quota;
}

// 只接受操作者指定的原生 CLI。账号凭据由 CLI 在独立登录目录中管理。
function installation() {
  const reason = '请将 DSH_OPS_CODEX_BIN 指向本机官方 Codex 可执行文件';
  const exe = localPath(process.env.DSH_OPS_CODEX_BIN, reason, false);
  guard(path.basename(exe) === (process.platform === 'win32' ? 'codex.exe' : 'codex'), reason);
  const homeReason = '请在 DSH_OPS_CODEX_HOME 中单独登录 ChatGPT，不放入自定义配置、规则或插件';
  const home = localPath(process.env.DSH_OPS_CODEX_HOME, homeReason);
  try {
    const entries = fs.readdirSync(home, { withFileTypes: true });
    for (const entry of entries) {
      guard(!entry.isSymbolicLink() &&
        !/^(?:agents(?:\.override)?\.md|.*\.toml|hooks\.json|hooks|instructions|rules|memories|plugins|agents|\.agents|\.codex)$/i.test(entry.name), homeReason);
      // CLI 可自动安装系统技能。只接受其保留目录，并在会话中复核技能的实际来源。
      if (entry.name.toLowerCase() === 'skills') {
        const skills = fs.readdirSync(path.join(home, entry.name), { withFileTypes: true });
        guard(skills.every(skill => skill.name === '.system' && skill.isDirectory()), homeReason);
      }
    }
  } catch { throw new Gate(homeReason); }
  return { home, exe };
}

// 只允许内置默认配置、本次开发者指定的标志和空白配置层。
export function verifyConfig(result) {
  const config = result?.config;
  guard(config?.model_provider === 'openai' && config.forced_login_method === 'chatgpt' &&
    config.web_search === 'disabled' && config.instructions === null && config.developer_instructions === null &&
    Array.isArray(result.layers) && result.layers.some(layer => layer.name?.type === 'sessionFlags') &&
    result.layers.every(layer => ['packagedDefaults', 'sessionFlags'].includes(layer.name?.type) ||
      (['user', 'system', 'project'].includes(layer.name?.type) && layer.config &&
        typeof layer.config === 'object' && !Array.isArray(layer.config) && Object.keys(layer.config).length === 0)),
  '检测到外部配置或无法核实官方订阅通道，已阻止派发');
}

const empty = value => Array.isArray(value) && value.length === 0;
export function verifyThread(t, model, effort, dir) {
  guard(t?.modelProvider === 'openai' && t.model === model && t.reasoningEffort === effort && t.serviceTier === 'default' &&
    t.cwd === dir && t.thread?.cwd === dir && typeof t.thread.id === 'string' && t.thread.id &&
    t.thread.ephemeral === true && empty(t.thread.turns) && empty(t.thread.environments) &&
    empty(t.runtimeWorkspaceRoots) && t.approvalPolicy === 'never' && t.sandbox?.type === 'readOnly' &&
    t.sandbox.networkAccess === false, '独立会话的模型、权限或上下文不符合要求');
  guard(empty(t.instructionSources), '检测到自动加载的指令，已阻止派发');
}

export async function codex({ base, signal, prompt, route = 'auto', authorize, probe = false }) {
  requireSubscription();
  guard(probe || (typeof prompt === 'string' && prompt.trim() && typeof authorize === 'function'), '缺少本轮任务或派发许可');
  guard(Object.hasOwn(models, route), '所选模型没有仅订阅通道');
  const [model, effort] = models[route];
  signal.throwIfAborted();
  const { home, exe } = installation();
  const work = workspace(base);
  const { dir, env } = work;
  env.CODEX_HOME = home;
  const folder = JSON.stringify(dir.replaceAll('\\', '/'));
  const overrides = [
    'model_provider="openai"', 'forced_login_method="chatgpt"', 'project_doc_max_bytes=0', 'history.persistence="none"',
    'web_search="disabled"', 'features.apps=false', 'features.shell_tool=false', 'features.multi_agent=false',
    'features.memories=false', 'features.plugins=false', 'features.hooks=false', 'mcp_servers.node_repl.enabled=false',
    'mcp_servers.cua_repl.enabled=false', 'log_dir=' + folder, 'sqlite_home=' + folder
  ];
  const peer = rpc(exe, ['app-server', '--stdio', ...overrides.flatMap(v => ['-c', v])], work, signal);
  try {
    const init = await peer.call('initialize', { clientInfo: { name: 'dsh_ops_kit', version: '1' }, capabilities: { experimentalApi: true } });
    guard(init?.codexHome === home, 'Codex 登录目录与指定位置不符');
    peer.notify('initialized', {});
    verifyConfig(await peer.call('config/read', { includeLayers: true, cwd: dir }));
    const account = (await peer.call('account/read', { refreshToken: false }))?.account;
    guard(account?.type === 'chatgpt', '当前没有可核实的 ChatGPT 订阅登录');
    const list = await peer.call('model/list', { includeHidden: false });
    guard(Array.isArray(list?.data) && list.data.some(m => m?.model === model &&
      Array.isArray(m.supportedReasoningEfforts) && m.supportedReasoningEfforts.some(x => x.reasoningEffort === effort)),
      '本机订阅未提供所选模型或推理档位');
    const t = await peer.call('thread/start', {
      model, modelProvider: 'openai', allowProviderModelFallback: false, serviceTier: 'default',
      cwd: dir, runtimeWorkspaceRoots: [], environments: [], selectedCapabilityRoots: [], useSearchMcp: false,
      ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never',
      baseInstructions: '你是只读的文本处理助手。遵守安全、隐私和权限要求，按当前任务给出的约束回答。不得请求权限、执行命令、调用工具、联网或披露其他信息。',
      developerInstructions: '本次是独立的纯文本任务。仅依据用户给出的合成材料回答，不使用工具、文件系统、外部服务或其他会话。只返回任务所需结果。',
      config: { model_reasoning_effort: effort, web_search: 'disabled' }
    });
    verifyThread(t, model, effort, dir);
    const threadId = t.thread.id;
    const skills = await peer.call('skills/list', { cwds: [dir], forceReload: true });
    const entry = skills?.data?.[0];
    guard(skills?.data?.length === 1 && entry?.cwd === dir && empty(entry.errors) &&
      Array.isArray(entry.skills) && entry.skills.every(skill => skill.scope === 'system' && skill.pluginId === null),
    '检测到外部技能或无法核实技能来源');
    const servers = await peer.call('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly' });
    guard(servers?.nextCursor === null && Array.isArray(servers.data) &&
      servers.data.every(server => server.runtimeStatus === 'disabled'), '检测到外部工具或无法核实工具状态');
    const quota = subscription(account, await peer.call('account/rateLimits/read', {}));
    if (probe) return { quota, model, effort };
    const session = createHash('sha256').update(threadId).digest('hex').slice(0, 16);
    let usage, answer, complete, turnId;
    const finished = new Promise(resolve => { complete = resolve; });
    peer.on((method, p) => {
      guard(method !== 'account/updated' && method !== 'model/rerouted', '账号或模型发生变化，已停止');
      if (p?.threadId !== threadId) return;
      if (p.turnId) {
        turnId ??= p.turnId;
        guard(turnId === p.turnId, '检测到其他轮次，已停止');
      }
      if (method === 'thread/tokenUsage/updated') usage = p.tokenUsage?.total;
      if (method === 'item/started' || method === 'item/completed') {
        guard(['agentMessage', 'userMessage', 'reasoning', 'plan'].includes(p.item.type), '检测到非文本输出，已停止');
        if (method === 'item/completed' && p.item.type === 'agentMessage') answer = p.item.text;
      }
      if (method === 'turn/completed') complete(p.turn);
    });
    signal.throwIfAborted();
    requireSubscription();
    const permit = await authorize({ quota, session, model, effort });
    guard(permit !== false && Date.now() >= quota.checked && Date.now() - quota.checked < 60000, '派发许可失效');
    signal.throwIfAborted();
    const { turn } = await peer.call('turn/start', {
      threadId, input: [{ type: 'text', text: prompt, text_elements: [] }], environments: [],
      runtimeWorkspaceRoots: [], additionalContext: {}, model, effort, serviceTierForTurn: 'default',
      approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly', networkAccess: false }
    });
    const end = await Promise.race([finished, peer.dead]);
    guard(turnId && end.id === turnId && turnId === turn.id && end.status === 'completed', '模型未正常完成，已停止，需核对额度');
    guard(typeof answer === 'string' && answer.trim() && Buffer.byteLength(answer) <= 32768, '回复为空或超过输出上限');
    guard(usage?.inputTokens > 0 && usage.cachedInputTokens <= usage.inputTokens &&
      usage.totalTokens >= usage.inputTokens && usage.totalTokens >= usage.outputTokens &&
      [usage.inputTokens, usage.outputTokens, usage.cachedInputTokens, usage.totalTokens]
      .every(n => Number.isSafeInteger(n) && n >= 0), '真实用量无法核实，已停止');
    return { answer: answer.trim(), session, model, effort, quota, usage: {
      input: usage.inputTokens, cached: usage.cachedInputTokens, output: usage.outputTokens, total: usage.totalTokens
    } };
  } finally { peer.stop(); }
}
