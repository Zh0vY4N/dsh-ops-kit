// 指挥部 2.0。只处理纯文本和逻辑文件名，不把用户输入解析为命令或磁盘路径。
import { createHash, randomUUID } from 'node:crypto';
import { addReviewer, teamContext, teamInstructions, inspectTeam } from './team.mjs';
import { startPlan } from './autonomous.mjs';
import { decompose } from './planner.mjs';
import { validMemoryKey } from './team-memory.mjs';

export class InputError extends Error {}
export function requireInput(test, message) {
  if (!test) throw new InputError(message);
}
export const bytes = value => Buffer.byteLength(JSON.stringify(value));
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const routes = {
  auto: '自动选择', flash: 'DeepSeek V4.1 Flash · 高（模拟）',
  astra: 'GPT-6.3 Astra · 超高', max: 'GPT-6.3 Astra · Max'
};
export const executors = {
  simulation: '本地模拟', codex: 'Codex · ChatGPT 订阅', dsh: 'DSH · ChatGPT 订阅',
  team: '自动协作 · DSH + Codex', dual: '独立协作 · DeepSeek 充值余额 + Codex 订阅'
};
const collaborative = executor => executor === 'team' || executor === 'dual';
export const scenarios = { normal: '正常完成', fix: '首次验收失败', fail: '持续验收失败', limit: '首次限流', busy: '持续限流' };

export function redact(text) {
  return text.replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi, '[已隐藏]')
    .replace(/((?:authorization|cookie|password|passwd|api[_-]?key|(?:access[_-]?|refresh[_-]?)?token|secret|密钥|密码|口令|令牌)["']?\s*[:=：]\s*)[^\r\n]+/gi, '$1[已隐藏]')
    .replace(/\b(?:bearer\s+[\w.+/=-]+|sk-[\w-]{8,}|gh[pousr]_[\w-]{10,})/gi, '[已隐藏]')
    // 从地址开头匹配，避免无空格长日志从每个字符开始反复扫至行尾。
    .replace(/(?<![\w.+-])[\w.+-]+@[\w.-]+\.\w+|\b1[3-9]\d{9}\b/g, '[已隐藏]');
}

export function field(value, max = 2048) {
  requireInput(typeof value === 'string' && value.length <= max && !value.includes('\0'), '文本格式或长度不合适，请分成更小的任务');
  return redact(value.trim());
}

export function integer(n, min, max) {
  requireInput(Number.isSafeInteger(n) && n >= min && n <= max, '请填写 ' + min + ' 到 ' + max + ' 之间的整数');
  return n;
}

function choice(options, name) {
  requireInput(typeof name === 'string' && Object.hasOwn(options, name), '没有这个选项');
  return name;
}

export function settings(input, old = {}) {
  const value = { budget: 12, retries: 2, limit: 4096, totalLimit: null,
    tokenLimit: 16384, totalTokenLimit: null, route: 'auto', executor: 'simulation', ...old, ...input };
  requireInput(value.executor === 'simulation' || value.route !== 'flash', 'Flash 没有已核实的订阅通道，请选择其他模型');
  requireInput(!collaborative(value.executor) || value.route === 'auto', '协作模式仅支持自动分配');
  return {
    budget: value.budget === null ? null : integer(value.budget, 0, 10000),
    retries: integer(value.retries, 0, 10),
    limit: integer(value.limit, 512, 32768),
    totalLimit: value.totalLimit == null ? null : integer(value.totalLimit, 0, 100000000),
    tokenLimit: integer(value.tokenLimit, 2048, 131072),
    totalTokenLimit: value.totalTokenLimit == null ? null : integer(value.totalTokenLimit, 0, 100000000),
    route: choice(routes, value.route), executor: choice(executors, value.executor)
  };
}

function sources(text, count) {
  const seen = new Set();
  return field(text, 8000).split(/\r?\n/).filter(s => s.trim()).map(row => {
    const [file, ...rest] = row.split('|');
    const match = /^@(\d+)\s+(.+)$/.exec(file.trim());
    const number = match ? integer(Number(match[1]), 1, count) : null;
    const name = (match ? match[2] : file).trim().normalize('NFKC').replaceAll('\\', '/').replace(/\/+/g, '/').toLowerCase();
    requireInput(name.length <= 180 && name.split('/').every(part =>
      part && !/[. ]$|[<>:"?*\x00-\x1f~]/.test(part) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)),
    '请填项目相对文件名，每行一个，不支持绝对路径或上级目录');
    requireInput(seen.size < 16 && !seen.has(name), '文件重复或超过 16 个');
    seen.add(name);
    return { name, excerpt: field(rest.join('|'), 1024), number };
  });
}

export function plan(input) {
  const lines = field(input.text, 24000).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const team = collaborative(input.executor);
  const memoryKey = input.memoryKey ?? '';
  requireInput(memoryKey === '' || (team && validMemoryKey(memoryKey)), '请用不含敏感信息的简短协作主题');
  const pins = {
    latest: '', additions: [], scope: field(input.scope ?? ''),
    forbidden: field(input.forbidden ?? ''), acceptance: field(input.acceptance ?? '')
  };
  requireInput(input.autonomous == null || typeof input.autonomous === 'boolean', '自主规划开关不合法');
  if (input.autonomous) {
    requireInput(input.executor === 'dual' && lines.length, '自主规划需要独立协作通道和一个目标');
    requireInput(settings(input).budget >= 4, '自主规划至少需要 4 次会话');
  }
  const { plan: strategy, work } = input.autonomous ? startPlan(lines.join('\n')) : team ? decompose(lines, pins.acceptance) :
    { work: lines.map(goal => ({ goal })) };
  requireInput(work.length && work.length <= 200, '请填写 1 到 200 步');
  const files = sources(input.files ?? '', work.length);
  const job = {
    scenario: choice(scenarios, input.scenario ?? 'normal'), config: settings(input), pins, files,
    steps: work.map((item, i) => ({ ...item, number: i + 1, receipt: randomUUID().slice(0, 12),
      attempts: 0, evidence: null, artifact: null })),
    index: 0, revision: 1, attempts: 0, used: 0, due: 0, phase: 'queued', hold: '',
    context: { session: 1, history: 0, first: 0, last: 0, peak: 0, total: 0,
      tokenFirst: 0, tokenLast: 0, tokenPeak: 0, tokenTotal: 0, inputTokens: 0,
      cachedInputTokens: 0, outputTokens: 0, realCalls: 0 },
    progress: { verified: 0, proof: null, problem: '', next: '等待派工' }
  };
  if (team) addReviewer(job, memoryKey, strategy);
  return job;
}

// 更新要求仅影响尚未验收的步骤。补充是累加，更正替换上一次更正，不从历史日志回填。
export function revise(job, input) {
  const next = { ...job.pins };
  for (const key of ['scope', 'forbidden', 'acceptance', 'latest']) {
    if (Object.hasOwn(input, key)) next[key] = field(input[key]);
  }
  if (input.addition !== undefined) {
    const note = field(input.addition);
    requireInput(note, '请填写补充内容');
    next.additions = [...next.additions, note];
  }
  if (input.additions !== undefined) {
    requireInput(Array.isArray(input.additions), '补充内容应逐条填写');
    next.additions = input.additions.map(x => field(x)).filter(Boolean);
  }
  requireInput(bytes(next) <= 30000, '要求过长，请先合并或拆小。原有要求已保留');
  const config = settings(input, job.config);
  requireInput(config.budget == null || config.budget >= job.used, '新额度不能低于已用额度');
  requireInput(config.totalLimit == null || config.totalLimit >= job.context.total, '累计输入上限不能低于已用字节数');
  requireInput(config.totalTokenLimit == null || config.totalTokenLimit >= (job.context.tokenTotal || 0), '累计 token 上限不能低于已用量');
  requireInput(config.executor === (job.config.executor ?? 'simulation'), '请为不同执行器新建任务');
  requireInput(input.memoryKey == null || input.memoryKey === (job.team?.memoryKey || ''), '更改记忆主题请新建任务');
  const changed = digest(next) !== digest(job.pins);
  job.config = config;
  if (changed) {
    job.pins = next;
    job.revision++;
    job.context.history = 0;
    job.context.session++;
  }
  return changed;
}

export function routeFor(job, review = false) {
  if (job.team && !review) return job.steps[job.index].assignment.model;
  if (job.config.executor && job.config.executor !== 'simulation') {
    if (review) return '本机核对回执';
    return job.config.route === 'auto' ? 'GPT-6 Luna · 低' : routes[job.config.route];
  }
  if (job.config.route !== 'auto') return routes[job.config.route];
  return review || /架构|复杂依赖|关键复核/.test(job.steps[job.index].goal) ? routes.astra : routes.flash;
}

// 以 UTF-8 字节计入完整请求和模拟会话自动携带量。历史只有计数，不读取聊天或拼接历轮摘要。
export function prepare(job, versions) {
  const step = job.steps[job.index];
  const { limit } = job.config;
  const request = {
    priority: '最新更正优先，遵守范围和禁令。只读处理，不执行命令，不访问外部资源。',
    ...job.pins, goal: step.goal, receipt: step.receipt, files: versions, verified: job.progress.verified,
    lastFailure: step.evidence, route: routeFor(job)
  };
  if (job.team) {
    request.team = teamContext(job, step);
    if ((!request.team.review && !request.team.finalWork) || request.team.stage === 'plan') request.acceptance = request.team.stage === 'plan' && !job.pins.acceptance.startsWith('结果等于：') ? job.pins.acceptance : '';
  }
  const real = job.config.executor && job.config.executor !== 'simulation';
  const sizeOf = value => real ? Buffer.byteLength(promptFor(value)) : bytes(value);
  const size = sizeOf(request);
  if (size > limit) {
    // 只沿完整句子拆目标。范围、禁令、验收和证据一字不截。
    const parts = step.goal.split(/(?<=[。；;])\s*/u).filter(Boolean);
    if (!job.team && parts.length > 1 && !step.attempts && parts.length + job.steps.length - 1 <= 200 &&
        parts.every(goal => sizeOf({ ...request, goal }) <= limit)) return { parts };
    return { blocked: '必要输入 ' + size + ' 字节超限，请拆分要求或调高单轮上限' };
  }
  const ctx = job.context;
  const available = (job.config.totalLimit ?? Infinity) - ctx.total;
  const rotate = ctx.history > 0 && ((ctx.history + size) * 5 >= limit * 4 || ctx.history + size > available);
  const carried = rotate || real ? 0 : ctx.history;
  return { request, size, rotate, carried, input: carried + size };
}

export function promptFor(request) {
  const lines = [
    '这是一次独立的只读文本任务。只依据下面给出的合成材料回答。',
    '最新更正优先，遵守范围和禁令。不要调用工具、文件系统、外部服务，也不要补充未提供的事实。',
    ...(request.team ? teamInstructions(request.team) : ['请严格只输出一个 JSON 对象，字段为 receipt、status、result。完成时 status 为 done，无法完成时为 blocked，receipt 必须原样保留。']),
    'result 写简短的完成结果，不要包含 JSON 以外的 Markdown 或解释。',
    JSON.stringify({ goal: request.goal, latest: request.latest, additions: request.additions,
      scope: request.scope, forbidden: request.forbidden,
      acceptance: request.acceptance?.startsWith('结果等于：') ? '只返回所求结果，按原文精确核对' : request.acceptance,
      files: request.files, verified: request.verified, lastFailure: request.lastFailure,
      team: request.team, receipt: request.receipt })
  ];
  return lines.join('\n');
}

export function inspectRealReceipt(answer, request) {
  if (typeof answer !== 'string' || !answer.trim()) return { error: '真实会话没有返回文本' };
  let text = answer.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced) text = fenced[1].trim();
  let value;
  try { value = JSON.parse(text); } catch { return { error: '真实回执不是合法 JSON' }; }
  if (!value || value.receipt !== request.receipt || value.status !== 'done' ||
      typeof value.result !== 'string' || !value.result.trim() || value.result.length > 12000) {
    return { error: '真实回执的编号、状态或结果不符合验收条件' };
  }
  const extra = request.team ? inspectTeam(value, request, redact) : {};
  if (extra.error) return extra;
  if (request.team?.stage !== 'plan' && request.acceptance?.startsWith('结果等于：') &&
      value.result.trim() !== request.acceptance.slice(5).trim()) return { error: '结果与指定的验收值不一致' };
  return { value: { receipt: value.receipt, status: value.status, result: redact(value.result.trim()), ...extra } };
}

export function recordInput(job, pack, output) {
  const ctx = job.context;
  if (pack.rotate) ctx.session++;
  ctx.first ||= pack.input;
  ctx.last = pack.input;
  ctx.peak = Math.max(ctx.peak, pack.input);
  ctx.total += pack.input;
  ctx.history = pack.input + bytes(output);
}

export function recordUsage(job, usage) {
  const ctx = job.context;
  const { input, cached, output, total } = usage || {};
  requireInput([input, cached, output, total].every(n => Number.isSafeInteger(n) && n >= 0) &&
    input > 0 && cached <= input && total === input + output,
    '真实用量无法核实');
  ctx.tokenFirst ||= input;
  ctx.tokenLast = input;
  ctx.tokenPeak = Math.max(ctx.tokenPeak, input);
  ctx.tokenTotal += total;
  ctx.inputTokens += input;
  ctx.cachedInputTokens += cached;
  ctx.outputTokens += output;
  ctx.lastTotal = total;
  return { input, cached, output, total };
}

// 模拟器只产出结构化回执。独立检查会重新读取回执，按当前要求和文件版本核对。
export function simulate(pack, scenario, attempt) {
  if (scenario === 'busy' || (scenario === 'limit' && attempt === 1)) return { limited: true };
  const bad = scenario === 'fail' || (scenario === 'fix' && attempt === 1);
  return {
    goal: pack.request.goal,
    proof: bad ? '' : digest(pack.request),
    acceptance: pack.request.acceptance,
    repairedFrom: pack.request.lastFailure?.event ?? null
  };
}

export function inspectReceipt(receipt, expected) {
  if (!receipt || !receipt.proof) return '产物缺少验收凭据';
  if (!expected.request || receipt.proof !== digest(expected.request)) return '要求或文件版本已变化，需重新执行';
  if (receipt.goal !== expected.request.goal || receipt.acceptance !== expected.request.acceptance ||
      receipt.repairedFrom !== (expected.request.lastFailure?.event ?? null)) return '产物与目标、验收条件或返工依据不一致';
  return '';
}
