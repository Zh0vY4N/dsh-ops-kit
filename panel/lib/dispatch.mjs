import { DatabaseSync } from 'node:sqlite';
import { Gate, guard } from './runtime.mjs';
import { autonomous, expand, repair } from './autonomous.mjs';
import { assign, connect, sourceRule } from './team.mjs';
import { openTeamMemory } from './team-memory.mjs';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { digest, field, integer, plan, revise, routes, executors, scenarios, requireInput,
  prepare, promptFor, settings, recordInput, recordUsage, simulate, inspectReceipt,
  inspectRealReceipt, routeFor, redact } from './brief.mjs';

const active = ['queued', 'running', 'checking', 'waiting'];
const terminal = ['done', 'failed', 'cancelled'];
const labels = {
  queued: '排队中', running: '执行中', checking: '独立验收', waiting: '限流等待',
  paused: '已暂停', blocked: '待调整', done: '已完成', failed: '已停止', cancelled: '已取消'
};
const state = job => job.hold || job.phase;
const pageSize = 12;
const parallel = 2;
const instructions = {
  状态: 'status', 查看状态: 'status', 查询状态: 'status', 进度: 'status', 查看进度: 'status',
  额度: 'status', 剩余额度: 'status', 开销: 'status', 查看开销: 'status',
  暂停: 'pause', 暂停任务: 'pause', 继续: 'resume', 恢复: 'resume', 恢复任务: 'resume',
  取消: 'cancel', 取消任务: 'cancel'
};
function filesFor(job) {
  const number = job.steps[job.index]?.number;
  return job.files.filter(f => !f.number || f.number === number);
}
function describe(job) {
  return {
    id: job.id, title: (job.team?.plan?.objective || job.steps[0].goal).slice(0, 72), state: state(job), label: labels[state(job)],
    count: job.steps.length, verified: job.index, attempts: job.attempts, used: job.used,
    executor: job.config.executor ?? 'simulation', budget: job.config.budget, next: job.progress.next, due: job.due,
    terminal: terminal.includes(job.phase)
  };
}

// 队列事务只负责状态和证据。真实会话在事务提交后启动，避免子进程占住数据库锁。
export function openQueue(filename, { now = Date.now, makeLog = () => '', realExecutor = null, allowDual = false, allowOneFlash = false } = {}) {
  // 只认启动进程的明确授权，不将 HTTP 参数、旧队列或恢复操作视作余额授权。
  const dualEnabled = allowDual === true && typeof realExecutor === 'function';
  const dualDisabled = '未启用 DeepSeek 充值余额与 Codex 订阅独立协作';
  const available = { ...executors };
  if (!dualEnabled) delete available.dual;
  const db = new DatabaseSync(filename, { timeout: 3000 });
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
  db.exec(
    'CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY, status TEXT NOT NULL, turn INTEGER NOT NULL, body TEXT NOT NULL);' +
    'CREATE INDEX IF NOT EXISTS ready ON jobs(status,turn);' +
    'CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, job INTEGER REFERENCES jobs, at INTEGER, kind TEXT, note TEXT, data TEXT);' +
    'CREATE INDEX IF NOT EXISTS timeline ON events(job,seq);' +
    'CREATE TABLE IF NOT EXISTS requests(key TEXT PRIMARY KEY, fingerprint TEXT, job INTEGER REFERENCES jobs);' +
    'CREATE TABLE IF NOT EXISTS versions(file TEXT PRIMARY KEY, version INTEGER NOT NULL);'
  );
  const activeReal = new Map();
  const memory = openTeamMemory(db);
  let closed = false;

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  // 旧队列没有 executor，必须继续走本地模拟。
  function decode(row) {
    const job = JSON.parse(row.body);
    job.config = settings({}, job.config);
    return job;
  }
  function read(id) {
    const row = db.prepare('SELECT body FROM jobs WHERE id=?').get(integer(id, 1, Number.MAX_SAFE_INTEGER));
    requireInput(row, '找不到这个任务');
    return decode(row);
  }
  function save(job) {
    db.prepare('UPDATE jobs SET status=?,turn=?,body=? WHERE id=?')
      .run(state(job), job.turn, JSON.stringify(job), job.id);
  }
  function event(job, kind, note, data = {}) {
    job.turn = db.prepare('INSERT INTO events(job,at,kind,note,data) VALUES(?,?,?,?,?)')
      .run(job.id, now(), kind, note, JSON.stringify(data)).lastInsertRowid;
    return job.turn;
  }
  function evidence(id, seq) {
    const row = db.prepare('SELECT seq,at,kind,note,data FROM events WHERE job=? AND seq=?')
      .get(integer(id, 1, Number.MAX_SAFE_INTEGER), integer(seq, 1, Number.MAX_SAFE_INTEGER));
    requireInput(row, '这个任务里没有这条证据');
    return { ...row, data: JSON.parse(row.data) };
  }
  // 只在队列发生变化时重新聚合计数。刷新和查询都不会启动执行器。
  let totals, totalsAt, dataVersion;
  function costs() {
    const seq = db.prepare('SELECT max(seq) n FROM events').get().n;
    const version = db.prepare('PRAGMA data_version').get().data_version;
    if (totals && seq === totalsAt && version === dataVersion) return { ...totals };
    const row = db.prepare(`SELECT
      total(body ->> '$.context.realCalls') modelCalls, total(body ->> '$.context.tokenTotal') totalTokens,
      total(body ->> '$.context.inputTokens') inputTokens, total(body ->> '$.context.cachedInputTokens') cachedInputTokens,
      total(body ->> '$.context.outputTokens') outputTokens, total(body ->> '$.context.unconfirmed') unconfirmed
      FROM jobs`).get();
    const q = db.prepare("SELECT body -> '$.lastQuota' q FROM jobs WHERE body ->> '$.lastQuota.checked' IS NOT NULL ORDER BY body ->> '$.lastQuota.checked' DESC LIMIT 1").get();
    totals = { ...row, realQuota: q ? JSON.parse(q.q) : null, estimatedCny: null, paidCny: row.modelCalls ? null : 0 };
    totalsAt = seq;
    dataVersion = version;
    return { ...totals };
  }
  function snapshot({ id, before, older } = {}) {
    const items = db.prepare('SELECT body FROM jobs WHERE id < ? ORDER BY id DESC LIMIT ?')
      .all(integer(before ?? Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER), pageSize + 1)
      .map(row => describe(JSON.parse(row.body)));
    const more = items.length > pageSize;
    if (more) items.pop();
    const counts = db.prepare('SELECT status, count(*) n FROM jobs GROUP BY status').all();
    const stats = Object.fromEntries(counts.map(r => [r.status, r.n]));
    const info = {
      ok: true, mode: realExecutor ? 'subscription-first' : 'simulation', routes, executors: available, scenarios,
      instructions, items, more, stats, costs: costs(),
      pending: active.reduce((n, k) => n + (stats[k] || 0), 0)
    };
    const selected = id ?? items[0]?.id;
    if (selected) {
      const job = read(selected);
      if (job.team) {
        const current = memory.recall(job.team.memoryKey)[0]?.id;
        for (const card of [...job.team.recalled, job.team.saved]) {
          if (card && card.id !== current) card.retired = true;
        }
      }
      const { active: inflight, ...publicJob } = job;
      info.job = { ...publicJob, ...describe(job), sent: !!inflight?.sent && inflight.expires > now(),
        uncertain: !!job.uncertain || !!inflight?.sent && inflight.expires <= now() };
      info.events = db.prepare('SELECT seq,at,kind,note FROM events WHERE job=? AND seq<? ORDER BY seq DESC LIMIT 12')
        .all(job.id, integer(older ?? Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER));
    }
    return info;
  }
  function create(input) {
    const job = plan(input);
    if (input.confirmOneFlash === true) {
      requireInput(autonomous(job) && allowOneFlash, '此通道不支持按目标单独确认余额');
      job.team.oneFlash = randomUUID();
    }
    requireInput(job.config.executor !== 'dual' || dualEnabled, dualDisabled);
    requireInput(job.config.executor !== 'dual' || input.confirmRecharge === true, '请明确确认使用 DeepSeek 充值余额');
    requireInput(job.config.executor === 'simulation' || realExecutor, '此面板只支持本机模拟');
    requireInput(db.prepare("SELECT count(*) n FROM jobs WHERE status NOT IN ('done','failed','cancelled')").get().n < 128,
      '本机已有 128 个未结束的任务，请先完成或取消部分任务');
    if (input.after != null) {
      const earlier = read(input.after);
      requireInput(!['failed', 'cancelled'].includes(earlier.phase), '前置任务没有通过验收');
      job.after = earlier.id;
    }
    job.id = db.prepare("INSERT INTO jobs(status,turn,body) VALUES('queued',0,'{}')").run().lastInsertRowid;
    event(job, 'create', autonomous(job) ? '等待强模型制定计划' : '已拆成 ' + job.steps.length + ' 步', {
      goals: job.steps.map(s => s.goal), files: job.files, after: job.after, pins: job.pins,
      config: job.config, scenario: job.scenario, plan: job.team?.plan
    });
    return job;
  }
  function control(job, input) {
    if (input.action === 'retireMemory') {
      requireInput(job.team && [...job.team.recalled, job.team.saved].some(c => c && c.id === input.memoryId) &&
        memory.retire(job.team.memoryKey, input.memoryId), '经验已停用或不属于本任务');
      event(job, 'retire', '停用项目经验 #' + input.memoryId);
      return;
    }
    requireInput(!terminal.includes(job.phase), '任务已结束，不能再次派发');
    requireInput(job.config.executor !== 'dual' || dualEnabled || ['pause', 'cancel'].includes(input.action),
      dualDisabled);
    requireInput(job.config.executor !== 'dual' || ['pause','cancel'].includes(input.action) ||
      input.confirmRecharge === true, '请明确确认使用 DeepSeek 充值余额');
    // 在模拟模式下收集的补充内容不得随旧任务带到之后的订阅会话。
    requireInput(job.config.executor === 'simulation' || realExecutor || ['pause', 'cancel'].includes(input.action),
      '本地模拟期间，订阅任务只可查看、暂停或取消。请开启订阅后再调整或恢复');
    if (job.active && !activeReal.has(job.id) && !(job.active.expires > now())) {
      job.uncertain = job.active.sent;
      job.active = null;
    }
    requireInput(!job.uncertain || ['cancel', 'pause'].includes(input.action),
      '已发出的请求结果未知，不能重复派发或调整。请先核对订阅记录');
    switch (input.action) {
      case 'pause':
        job.hold = 'paused';
        job.progress.next = job.active?.sent ? '本轮已发出，收回执后暂停' : '等待恢复';
        event(job, 'pause', '已暂停，保留当前进度');
        break;
      case 'resume':
        requireInput(job.hold, '任务正在调度中');
        requireInput(!job.uncertain && !job.active?.sent, '已发出的请求结果未知，不能重复派发。请先核对订阅记录');
        requireInput(!job.active && !activeReal.has(job.id), '会话正在结束，请稍后恢复');
        if (job.phase === 'checking') {
          requireInput((job.context.lastTotal || 0) <= job.config.tokenLimit &&
            (job.context.tokenTotal ?? 0) <= (job.config.totalTokenLimit ?? Infinity), '请先调整 token 上限再恢复');
          job.pendingReview = true;
        }
        job.hold = '';
        if (job.phase === 'checking' || job.phase === 'running') job.phase = 'queued';
        job.progress.next = labels[job.phase];
        event(job, 'resume', '从原进度恢复');
        break;
      case 'cancel':
        job.hold = '';
        job.phase = 'cancelled';
        job.progress.next = '已取消，不再派发';
        event(job, 'cancel', job.progress.next);
        break;
      case 'update': {
        requireInput(!job.active && !activeReal.has(job.id), '请等待本轮会话结束后调整');
        requireInput(input.revision === job.revision, '要求已更新，请刷新后核对再保存');
        const oldRoute = job.config.route, oldExecutor = job.config.executor;
        const changed = revise(job, input);
        requireInput(!changed || !autonomous(job) || !job.used, '自主规划已启动，更改目标请新建任务以免混用计划');
        if (job.team && changed && job.steps[job.index].assignment.role === 'review') {
          // 旧要求下的结果不能替代新交付。重做最后一个工作步，早前已验收的步骤保留。
          job.index--;
          job.progress.verified = job.index;
          job.progress.proof = job.steps[job.index - 1]?.verifiedAt ?? null;
          job.phase = 'queued';
          job.pendingReview = false;
          job.steps[job.index].evidence = { problem: '复核前要求改变，重新交付' };
          delete job.steps[job.index].verifiedAt;
        }
        if (job.team) assign(job);
        if (!changed) job.revision++;
        const seq = event(job, 'update', '已保存待验收步骤的要求和上限', { pins: job.pins, config: job.config });
        if ((job.phase === 'checking' || job.pendingReview) &&
            (changed || oldRoute !== job.config.route || oldExecutor !== job.config.executor)) {
          const step = job.steps[job.index];
          step.evidence = { event: seq, problem: '按更新后的要求重做' };
          job.pendingReview = false;
          job.phase = 'queued';
        }
        if (!job.hold) job.progress.next = labels[job.phase];
        break;
      }
      default: requireInput(false, '没有这个操作');
    }
  }
  function command(raw) {
    requireInput(raw && typeof raw === 'object' && !Array.isArray(raw), '请提交调度指令');
    const input = { ...raw };
    if (input.mode != null) {
      requireInput(input.mode === 'simulation' && (input.executor ?? 'simulation') === 'simulation',
        '兼容模式只支持模拟，请使用执行器选项');
      input.executor ??= input.mode;
    }
    if (input.action === 'say') {
      const text = field(input.text, 24000);
      const extra = /^(补充|追加|更正)[：:\s]+([\s\S]*)$/.exec(text);
      if (extra) {
        requireInput(extra[2].trim(), '请填写要补充或更正的内容');
        input.action = 'update';
        input[extra[1] === '更正' ? 'latest' : 'addition'] = extra[2];
      } else input.action = Object.hasOwn(instructions, text) ? instructions[text] : 'create';
    }
    if (input.action === 'status') return snapshot({ id: input.id });
    requireInput(typeof input.key === 'string' && /^[a-zA-Z0-9-]{12,80}$/.test(input.key), '缺少操作编号');
    let abortId = null;
    const result = transaction(() => {
      const fingerprint = digest(input);
      const existing = db.prepare('SELECT * FROM requests WHERE key=?').get(input.key);
      if (existing) {
        requireInput(existing.fingerprint === fingerprint, '操作编号已用于别的指令');
        return { ok: true, id: existing.job, duplicate: true };
      }
      let job;
      if (input.action === 'create') job = create(input);
      else {
        requireInput(input.id, '请先选择本机任务');
        job = read(input.id);
        control(job, input);
        if (input.action === 'pause' || input.action === 'cancel') abortId = job.id;
      }
      save(job);
      db.prepare('INSERT INTO requests VALUES(?,?,?)').run(input.key, fingerprint, job.id);
      return { ok: true, id: job.id };
    });
    if (abortId && (input.action === 'cancel' || !read(abortId).active?.sent)) activeReal.get(abortId)?.controller.abort();
    return result;
  }
  function versions(job) {
    const get = db.prepare('SELECT version FROM versions WHERE file=?');
    return filesFor(job).map(({ name, excerpt }) => ({ name, excerpt, version: get.get(name)?.version ?? 0 }));
  }
  function stop(job, problem, blocked = false) {
    if (blocked) job.hold = 'blocked';
    else job.phase = 'failed';
    job.progress.problem = redact(problem);
    job.progress.next = job.uncertain ? (job.config.executor === 'dual' ? '请核对对应平台用量' : '请核对订阅记录') :
      blocked ? '调整后恢复' : '停止派发';
    event(job, 'stop', job.progress.problem);
  }
  function retry(job, step, reason, seq, limited = false) {
    step.evidence = { problem: redact(reason), event: seq };
    if (step.attempts > job.config.retries) return stop(job, reason + '，已达重试上限');
    job.phase = limited ? 'waiting' : 'queued';
    job.due = limited ? now() + Math.min(60000, 2000 * 2 ** (step.attempts - 1)) : 0;
    job.progress.problem = redact(reason);
    job.progress.next = limited ? '退避后重试' : '带失败证据返工';
  }
  function executeSimulation(job) {
    const step = job.steps[job.index], pack = prepare(job, versions(job));
    if (pack.blocked) return stop(job, pack.blocked, true);
    if (pack.parts) {
      job.steps.splice(job.index, 1, ...pack.parts.map(goal => ({ ...step, goal, receipt: randomUUID().slice(0, 12) })));
      job.phase = 'queued';
      job.progress.next = '按完整句子分步执行';
      event(job, 'split', '输入超限，拆为 ' + pack.parts.length + ' 步', { goals: pack.parts });
      return;
    }
    if (job.config.totalLimit != null && job.context.total + pack.input > job.config.totalLimit) {
      return stop(job, '累计输入额度不足，本轮需要 ' + pack.input + ' 字节', true);
    }
    step.attempts++;
    job.attempts++;
    const output = simulate(pack, job.scenario, job.attempts);
    recordInput(job, pack, output);
    const log = redact(makeLog(job.id, job.attempts));
    const data = { request: pack.request, output, session: job.context.session, executor: 'simulation',
      input: pack.input, carried: pack.carried, rotated: pack.rotate, attempt: step.attempts, log };
    if (output.limited) {
      const seq = event(job, 'limit', '模拟限流，本次未扣额度', data);
      retry(job, step, '遇到限流', seq, true);
      return;
    }
    job.used++;
    step.artifact = event(job, 'receipt', '第 ' + (job.index + 1) + ' 步 · 模拟产物', data);
    job.phase = 'checking';
    job.progress.next = '独立核对产物 #' + step.artifact;
  }
  function prepareReal(job) {
    if (!realExecutor) {
      stop(job, '真实执行器未接入，已阻止派发', true);
      return null;
    }
    const step = job.steps[job.index];
    if (job.team) {
      if (autonomous(job) && step.stage === 'plan') {
        step.maxTasks = Math.min(4, job.config.budget - job.used - 2);
        if (step.maxTasks < 2) {
          stop(job, '会话不足，规划、两项工作和验收至少需要 4 次', true);
          return null;
        }
      }
      if (job.team.plan && !['explicit', 'direct'].includes(job.team.plan.strategy) &&
          job.config.budget - job.used < job.steps.length - job.index) {
        stop(job, '剩余会话次数不足以完成所有步骤及独立复核，已暂停', true);
        return null;
      }
      const team = job.team, cards = memory.recall(team.memoryKey);
      if (!job.used) team.recalled = cards;
      if (team.recalled[0]?.id !== cards[0]?.id) {
        stop(job, '经验已更改或停用，请新建任务以避免混用旧结果', true);
        return null;
      }
      assign(job);
      connect(job, evidence);
    }
    // 新请求使用新的回执编号。已落盘待验收的请求走 check，不更换编号。
    step.receipt = randomUUID().slice(0, 12);
    const pack = prepare(job, versions(job));
    if (pack.blocked) {
      stop(job, pack.blocked, true);
      return null;
    }
    if (pack.parts) {
      job.steps.splice(job.index, 1, ...pack.parts.map(goal => ({ ...step, goal, receipt: randomUUID().slice(0, 12) })));
      job.phase = 'queued';
      job.progress.next = '按完整句子分步执行';
      event(job, 'split', '输入超限，拆为 ' + pack.parts.length + ' 步', { goals: pack.parts });
      return null;
    }
    if (job.config.totalLimit != null && job.context.total + pack.input > job.config.totalLimit) {
      stop(job, '累计输入额度不足，本轮需要 ' + pack.input + ' 字节', true);
      return null;
    }
    // 预估只用于拒绝明显放不下的任务。实际会话开销由回执结算。
    const prompt = promptFor(pack.request);
    const estimate = Math.max(8192, job.context.tokenPeak) + pack.input + 2048;
    if (estimate > job.config.tokenLimit || estimate + job.context.tokenTotal > (job.config.totalTokenLimit ?? Infinity)) {
      stop(job, '本轮预留 ' + estimate + ' token，单轮或累计预算不足', true);
      return null;
    }
    const attemptId = randomUUID();
    job.active = { attemptId, sent: false, expires: now() + 130000 };
    const { executor, route } = step.assignment ?? job.config;
    guard(['codex','dsh'].includes(executor), '没有匹配的订阅执行器');
    const native = job.config.executor === 'dual' && executor === 'dsh';
    job.progress.next = native ? '核验 DeepSeek 充值余额与模型权限' : '核验订阅与模型权限';
    event(job, 'preflight', step.assignment?.reason ?? job.progress.next, { estimate, executor,
      assignment: step.assignment, from: step.handoff?.proof, memory: job.team?.recalled.map(c => c.id) });
    return { id: job.id, attemptId, executor, route, native, oneFlash: native && job.team?.oneFlash, dual: job.config.executor === 'dual',
      request: pack.request, prompt, input: pack.input, estimate };
  }

  // 最后一次许可和占用次数一并落盘，随后执行器才能发出 turn/start。
  function authorize(launch, signal, info) {
    signal.throwIfAborted();
    transaction(() => {
      const job = read(launch.id), ctx = job.context;
      guard(!job.uncertain && job.active?.attemptId === launch.attemptId && !job.active.sent && state(job) === 'running' &&
        job.config.budget != null && job.used < job.config.budget && info?.quota &&
        info.quota.checked <= now() && now() - info.quota.checked < 60000, '派发许可已变化');
      if (job.team) {
        const a = job.steps[job.index].assignment;
        if (launch.native) guard(info.quota.provider === 'deepseek-account', '未核实 DeepSeek 账号余额来源');
        guard(info.model === a.model && info.effort === a.effort && info.session &&
          !job.steps.some(s => s.session === info.session), '协作会话或模型与分配不符');
        guard(memory.recall(job.team.memoryKey)[0]?.id === job.team.recalled[0]?.id, '经验发生变化，已阻止派发');
        job.active.session = info.session;
      }
      job.active.sent = true;
      job.progress.problem = '';
      if (launch.native) job.lastDeepSeekQuota = info.quota;
      else job.lastQuota = info.quota;
      job.attempts++;
      job.steps[job.index].attempts++;
      job.used++;
      ctx.realCalls++;
      ctx.unconfirmed = (ctx.unconfirmed || 0) + 1;
      ctx.session = ctx.realCalls;
      ctx.history = 0;
      ctx.first ||= launch.input;
      ctx.last = launch.input;
      ctx.total += launch.input;
      ctx.peak = Math.max(ctx.peak, launch.input);
      job.progress.next = '等待 ' + (launch.executor === 'codex' ? 'Codex' : 'DSH') + ' 回执';
      event(job, 'real-start', job.progress.next, { ...info, executor: launch.executor,
        input: launch.input, attempt: job.attempts, estimate: launch.estimate });
      save(job);
    });
    return true;
  }

  function settle(launch, result, error) {
    if (closed) return;
    transaction(() => {
      const job = read(launch.id);
      if (job.active?.attemptId !== launch.attemptId) return;
      const sent = job.active.sent;
      const step = job.steps[job.index];
      const session = job.active.session;
      job.active = null;
      if (error || !sent) {
        const reason = error instanceof Gate ? redact(error.message) : '独立会话未能确认结果';
        if (!sent && error instanceof Gate && error.quota) {
          if (launch.native) job.lastDeepSeekQuota = error.quota;
          else job.lastQuota = error.quota;
        }
        event(job, 'real-error', reason, { sent, retryAt: error?.retryAt || 0 });
        if (sent) {
          job.uncertain = true;
          job.progress.problem = '请求已发出，结果和用量未知，禁止自动重发';
          if (!job.hold && !terminal.includes(job.phase)) stop(job, job.progress.problem, true);
        } else if (!terminal.includes(job.phase)) {
          job.phase = 'queued';
          if (!job.hold && error instanceof Gate && Number.isSafeInteger(error.retryAt) && error.retryAt > now()) {
            job.phase = 'waiting';
            job.due = error.retryAt;
            job.progress.problem = reason;
            job.progress.next = '重置后重新核验订阅';
          } else if (!job.hold) stop(job, reason, true);
        }
      } else {
        const usage = recordUsage(job, result.usage);
        job.context.unconfirmed--;
        if (job.team) {
          if (launch.native) guard(result.provider === 'deepseek-account', '实际执行通道与 DeepSeek 账号不匹配');
          guard(result.session === session && result.model === step.assignment.model &&
            result.effort === step.assignment.effort && !!result.dshSession === (launch.executor === 'dsh'),
          '实际执行会话不匹配');
          step.session = session;
        }
        const inspected = inspectRealReceipt(result.answer, launch.request);
        const output = inspected.value ? { value: inspected.value } : inspected;
        const data = { real: true, executor: launch.executor, request: launch.request, output,
          usage, quota: launch.native ? job.lastDeepSeekQuota : job.lastQuota,
          ...(launch.native ? { provider: result.provider, billing: result.billing } : {}),
          session: job.context.session, sessionId: result.session,
          dshSession: result.dshSession, model: result.model, effort: result.effort,
          input: launch.input, carried: 0, rotated: job.used > 1, attempt: step.attempts, estimate: launch.estimate };
        step.artifact = event(job, 'receipt', '第 ' + (job.index + 1) + ' 步 · 收到回执', data);
        if (!terminal.includes(job.phase)) {
          job.phase = 'checking';
          if (usage.total > job.config.tokenLimit || job.context.tokenTotal > (job.config.totalTokenLimit ?? Infinity)) {
            stop(job, '实际用量超过 token 上限，已停止后续派发', true);
          } else if (!job.hold) job.progress.next = '核对回执 #' + step.artifact;
        }
      }
      save(job);
    });
  }

  function launchReal(launch) {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
    activeReal.set(launch.id, { controller });
    const aborted = new Promise((_, reject) => signal.addEventListener('abort',
      () => reject(new Gate('会话取消或超时')), { once: true }));
    const request = Promise.resolve().then(() => realExecutor({
      executor: launch.executor, route: launch.route, prompt: launch.prompt, signal,
      ...(launch.dual ? { dual: true } : {}),
      ...(launch.native ? { provider: 'deepseek-account' } : {}),
      ...(launch.oneFlash ? {oneFlash: launch.oneFlash} : {}),
      authorize: info => authorize(launch, signal, info)
    }));
    // 只重试本地落盘，绝不因写库失败重新请求模型。
    async function persist(result, error) {
      for (let retry = 0; !closed; retry++) {
        try { return settle(launch, result, error); }
        catch (e) {
          if (retry >= 3 || e.code !== 'ERR_SQLITE_ERROR') return settle(launch, null, e);
          await delay(150 * 2 ** retry);
        }
      }
    }
    Promise.race([request, aborted]).then(result => persist(result), error => persist(null, error))
      .catch(() => { /* 仍写不进时保留占用，超时后按未知回执处理。 */ })
      .finally(() => activeReal.delete(launch.id));
  }
  function check(job) {
    const step = job.steps[job.index];
    const data = evidence(job.id, step.artifact).data;
    if (job.team && memory.recall(job.team.memoryKey)[0]?.id !== job.team.recalled[0]?.id) {
      return stop(job, '使用的经验已变更或停用，保留本次用量，停止验收');
    }
    const expected = prepare(job, versions(job));
    const problem = data.real
      ? (!expected.request || digest(data.request) !== digest(expected.request) ? '要求或文件版本已变化，需重新执行' :
          data.output.error || inspectRealReceipt(JSON.stringify(data.output.value), expected.request).error || '')
      : inspectReceipt(data.output, expected);
    const seq = event(job, 'review', problem || '第 ' + (job.index + 1) + ' 步验收通过', {
      artifact: step.artifact, route: routeFor(job, true), executor: data.executor, passed: !problem
    });
    if (job.team && expected.request && digest(data.request) === digest(expected.request) && data.output.rejected && step.assignment.role === 'review') {
      if (step.attempts > job.config.retries) return stop(job, '独立复核未通过，已达重试上限');
      if (autonomous(job)) {
        repair(job, data.output.error, seq);
        assign(job);
        return;
      }
      const last = job.steps[--job.index];
      delete last.verifiedAt;
      job.progress.verified = job.index;
      job.progress.proof = job.steps[job.index - 1]?.verifiedAt ?? null;
      retry(job, last, problem, seq);
      assign(job);
      return;
    }
    if (problem && autonomous(job) && step.worker === 'flash') return stop(job, problem + '，不自动重复使用充值余额');
    if (problem) return retry(job, step, problem, seq);
    if (autonomous(job) && step.stage === 'plan') {
      expand(job, data.output.value);
      assign(job);
      event(job, 'plan', '强模型已分配 ' + (job.steps.length - 2) + ' 项工作', { proof: seq, criteria:job.team.plan.criteria });
    }
    const increment = db.prepare('INSERT INTO versions VALUES(?,1) ON CONFLICT(file) DO UPDATE SET version=version+1');
    if (!job.team) for (const f of filesFor(job)) increment.run(f.name);
    if (data.real) job.lastResult = data.output.value.result;
    step.verifiedAt = seq;
    job.index++;
    job.phase = job.index === job.steps.length ? 'done' : 'queued';
    if (job.team && job.phase === 'done') {
      if (autonomous(job)) job.team.checks = data.output.value.checks;
      const team = job.team, lesson = data.output.value.lesson;
      const prior = team.recalled[0]?.id;
      const author = job.steps.at(-2);
      const original = lesson && evidence(job.id, author.artifact).data;
      // 旧会话允许原路完成，但相同模型复核或交接来源异常时不写入跨模型经验。
      if (team.memoryKey && lesson && lesson === sourceRule(job) && prior === memory.recall(team.memoryKey)[0]?.id &&
          original?.real && original.output.value?.lesson === lesson && data.output.value?.approved === true &&
          author.verifiedAt === step.handoff?.proof && original.sessionId !== data.sessionId &&
          original.model !== data.model && (original.executor !== data.executor || (autonomous(job) &&
            job.steps.some(s => s.worker === 'flash' && s.verifiedAt)))) {
        team.saved = memory.save(team.memoryKey, lesson,
          { job: job.id, proof: seq, at: now(), replaceId: job.pins.latest ? prior : null });
        if (team.saved && team.saved.id !== prior) event(job, 'memory', '已核对并整理经验 #' + team.saved.id,
          { ...team.saved, authorProof: author.verifiedAt, authorModel: original.model, reviewerModel: data.model });
      }
    }
    job.progress = { verified: job.index, proof: seq, problem: '',
      next: job.phase === 'done' ? '全部验收通过' : '执行下一步' };
  }
  function tick() {
    if (closed || !db.prepare("SELECT 1 FROM jobs WHERE status IN ('queued','running','checking','waiting') LIMIT 1").get()) return;
    const launches = [];
    transaction(() => {
      const jobs = db.prepare("SELECT body FROM jobs WHERE status IN ('queued','running','checking','waiting') ORDER BY turn")
        .all().map(decode);
      const working = jobs.filter(j => (realExecutor || j.config.executor === 'simulation') && ['running', 'checking'].includes(j.phase));
      const locks = new Set(working.flatMap(j => filesFor(j).map(f => f.name)));
      let free = parallel - working.length;
      // 两条本地任务可并行。共享订阅的推理按次串行核验，防止两个会话同时跨过保留线。
      let subscriptionBusy = activeReal.size || working.some(j => j.active);

      for (const job of jobs) {
        // Leave queued work intact offline, but quarantine expired in-flight requests.
        if (!realExecutor && job.config.executor !== 'simulation' && !job.uncertain && !job.active) continue;
        if (job.uncertain) {
          stop(job, '上次请求已发出，回执未知，已阻止重复派发', true);
        } else if (job.active) {
          if (activeReal.has(job.id) || job.active.expires > now()) continue;
          job.uncertain = job.active.sent;
          job.active = null;
          job.phase = 'queued';
          if (job.uncertain) stop(job, '上次请求已发出，回执未知，已阻止重复派发', true);
          else event(job, 'recover', '上次订阅核验中断，重新排队');
        } else if (job.config.executor === 'dual' && !dualEnabled) {
          stop(job, dualDisabled, true);
        } else if (job.phase === 'checking') {
          check(job);
        } else if (job.due > now()) {
          continue;
        } else if (job.after && read(job.after).phase !== 'done') {
          if (!terminal.includes(read(job.after).phase)) continue;
          stop(job, '前置任务未通过验收');
        } else if (!job.pendingReview && (job.config.budget === null || job.used >= job.config.budget)) {
          stop(job, job.config.executor === 'simulation' ? (job.config.budget === null ? '模拟额度未知' : '模拟额度不足') : '订阅会话次数上限已用尽', true);
        } else if (!job.pendingReview && job.steps[job.index].attempts > job.config.retries) {
          stop(job, '已达重试上限');
        } else if (job.phase === 'running') {
          if (job.config.executor === 'simulation') executeSimulation(job);
          else {
            if (subscriptionBusy) continue;
            const launch = prepareReal(job);
            if (launch) {
              launches.push(launch);
              subscriptionBusy = true;
            }
          }
        } else {
          if (activeReal.has(job.id)) continue;
          const files = filesFor(job).map(f => f.name);
          if (free <= 0 || files.some(file => locks.has(file))) continue;
          if (!job.pendingReview && job.config.executor !== 'simulation' && subscriptionBusy) continue;
          if (!job.pendingReview && job.config.executor !== 'simulation') subscriptionBusy = true;
          files.forEach(file => locks.add(file));
          free--;
          job.due = 0;
          job.phase = job.pendingReview ? 'checking' : 'running';
          job.progress.next = job.pendingReview ? '继续验收已有产物' : '执行第 ' + (job.index + 1) + ' 步';
          event(job, job.pendingReview ? 'recheck' : 'start', job.progress.next, { files, executor: job.config.executor });
          job.pendingReview = false;
        }
        save(job);
      }
    });
    for (const launch of launches) launchReal(launch);
  }
  return {
    command, snapshot, tick, evidence,
    close: () => { closed = true; for (const item of activeReal.values()) item.controller.abort(); db.close(); }
  };
}
