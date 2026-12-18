(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const root = el('dispatch');
  const config = el('preferences');
  const initial = { budget: 12, retries: 2, limit: 4096, totalLimit: null,
    tokenLimit: 16384, totalTokenLimit: null, route: 'auto', scenario: 'normal', executor: 'simulation' };
  let defaults = { ...initial }, current, before, older, editing, instructions = {};
  let busy = false, version = 0, lastPick = '', lastDetail = '', retry;
  const fmt = n => n == null ? '未知' : n.toLocaleString('zh-CN');
  const time = ms => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });

  window.__uiConfirm = (message, { title, ok }) => new Promise(resolve => {
    const dialog = el('question');
    el('qTitle').textContent = title;
    el('qMessage').textContent = message;
    el('qYes').textContent = ok;
    dialog.returnValue = '';
    dialog.onclose = () => resolve(dialog.returnValue === 'yes');
    dialog.showModal();
  });

  async function api(params, body) {
    const url = '/api/dispatch?' + new URLSearchParams(Object.entries(params).filter(([, v]) => v != null));
    const response = await fetch(url, {
      cache: 'no-store', signal: AbortSignal.timeout(8000),
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Panel': 'dispatch' },
        body: JSON.stringify(body) } : {})
    });
    const data = await response.json();
    if (!data.ok) throw new Error(data.reason || '队列暂时不可用');
    return data;
  }

  const labels = { simulation: '本地模拟', codex: 'Codex', dsh: 'DSH', team: '共享订阅', dual: '独立协作' };
  const harness = { dsh: 'DSH SDK', codex: 'Codex CLI' };
  const collaborative = runner => runner === 'team' || runner === 'dual';
  const hasDual = data => data?.mode === 'subscription-first' && !!data.executors?.dual;
  function dualAvailable(data) {
    const t = data?.trial;
    return hasDual(data) && !data.stalled && !!t && t.reason === '' &&
      [t.capMicros, t.floorMicros, t.reservedMicros, t.remainingMicros].every(n => Number.isSafeInteger(n) && n >= 0) &&
      t.floorMicros >= 1500000 && t.remainingMicros > 0 && t.remainingMicros + t.reservedMicros === t.capMicros &&
      (t.expires == null || (Number.isSafeInteger(t.expires) && t.expires > Date.now()));
  }
  const dualLocked = '独立协作未启用，只可查看、暂停或取消。';
  const adapter = 'DSH SDK → 本机适配器 → Codex 的 ChatGPT 订阅。未调用 DeepSeek 模型。';
  const native = 'DSH 使用 DeepSeek Flash 高推理档，按用量从 DeepSeek 充值余额扣费。';
  const dual = native + 'Codex 仅使用 ChatGPT 订阅。不自动充值或切换付费渠道。';
  const trialText = t => dualAvailable(latest)
    ? ' 本机共用预算 ' + yuan(t.capMicros) + '，还可预留 ' + yuan(t.remainingMicros) + '，最低保留 ' + yuan(t.floorMicros) + '。'
    : ' 已停派，' + (t?.reason || '充值限制缺失、不可用或已达上限') + '。';
  const channel = runner => runner === 'dual' ? dual + trialText(latest?.trial) : ['team', 'dsh'].includes(runner) ? adapter :
    runner === 'codex' ? 'Codex CLI 使用 ChatGPT 订阅。' : '';
  const isWallet = q => q?.provider === 'deepseek-account';
  const yuan = n => Number.isSafeInteger(n) ? '¥' + (n / 1e6).toLocaleString('zh-CN', {
    minimumFractionDigits: 2, maximumFractionDigits: 6
  }) : '未核验';
  const walletText = q => !isWallet(q) ? 'DeepSeek 余额待核验' :
    'DeepSeek 派发前余额 ' + yuan(q.balanceMicros) + ' · 本次预留 ' + yuan(q.reserveMicros) +
    (Number.isSafeInteger(q.checked) ? ' · ' + date(q.checked) : '');
  function paintChannel(id, runner) {
    const line = channel(runner);
    el(id).hidden = !line;
    text(id, line);
  }
  let latest, expanded = false, view, drawn = '', lastRows = '', lastLog = '';
  const percent = (n, max) => max ? Math.min(100, n * 100 / max) : 0;
  const date = ms => new Date(ms).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  });
  const text = (id, val) => {
    const x = el(id);
    if (x.textContent !== val) x.textContent = val;
  };
  el('autonomous').onchange = () => defaultText();
  function defaultText() {
    const real = defaults.executor !== 'simulation';
    el('executor').value = defaults.executor;
    const team = collaborative(defaults.executor);
    el('teamHint').hidden = !team;
    el('autoOption').hidden = defaults.executor !== 'dual';
    const auto = defaults.executor === 'dual' && el('autonomous').checked;
    el('teamHint').querySelector('span').hidden = auto;
    paintChannel('composeChannel', defaults.executor);
    if (!team) delete defaults.memoryKey;
    else {
      defaults.route = 'auto';
      defaults.memoryKey ??= '';
      text('setMemory', defaults.memoryKey ? '记忆 · ' + defaults.memoryKey : '项目记忆已关闭');
    }
    text('defaults', (real ? '仅合成文本 · ' : '') +
      (defaults.budget == null ? '次数未知' : '最多 ' + defaults.budget + ' 次') + ' · 重试 ' + defaults.retries + ' 次');
    el('request').placeholder = auto ? '只输入一个目标，Astra 会拆解任务、分配模型并验收。仅限可分享的合成文本。' : team ? '描述完整目标，系统会分步执行并复核。仅输入可发给模型的合成材料。' :
      real ? '只输入可发给模型的合成材料，禁止填写凭据或隐私数据。\n每行一步，Ctrl + Enter 发送' :
      '输入任务，或给当前任务补充要求…\n每行一步，Ctrl + Enter 发送';
  }

  function layout(key, save = true) {
    if (!['studio', 'graph', 'timeline'].includes(key)) return;
    document.documentElement.dataset.view = key;
    view = key;
    document.querySelectorAll('[data-layout]').forEach(b => b.setAttribute('aria-pressed', b.dataset.layout === key));
    if (save) try { localStorage.setItem('dsh-ops-kit.view', key); } catch {}
    requestAnimationFrame(draw);
  }
  function draw() {
    const board = el('flowBoard'), wires = el('wires');
    if (board.hidden) return;
    const bounds = board.getBoundingClientRect();
    const vertical = getComputedStyle(board).display === 'flex';
    const center = id => {
      const node = el(id), icon = node.querySelector('svg');
      const r = (icon.clientWidth ? icon : node).getBoundingClientRect();
      return [r.left - bounds.left + r.width / 2 - 1, r.top - bounds.top + r.height / 2 - 1];
    };
    const endpoints = board.dataset.route === 'real' ? ['flowCodex','flowDsh'] : ['simNode'];
    const pairs = [['flowInput','flowContext'], ...endpoints.flatMap(e => [['flowContext',e],[e,'flowReview']]), ['flowReview','flowResult']];
    const paths = pairs.map(([a,b]) => {
      const [x,y] = center(a), [u,v] = center(b);
      const target = el(b);
      let state = target.classList.contains('active') ? 'live' : target.classList.contains('done') ? 'done' : '';
      if (el(a).dataset.unused || target.dataset.unused) state = '';
      if (vertical && endpoints.length > 1 && (el(a).dataset.unused || target.dataset.unused)) return '';
      const m = (x+u)/2;
      return '<path class="' + state + '" d="M' + x + ' ' + y + (vertical ?
        ' V' + v : ' C' + m + ' ' + y + ' ' + m + ' ' + v + ' ' + u + ' ' + v) + '"/>';
    }).join('');
    if (drawn !== paths) { wires.innerHTML = paths; drawn = paths; }
  }
  new ResizeObserver(draw).observe(el('flowBoard'));
  let saved;
  try { saved = localStorage.getItem('dsh-ops-kit.view'); } catch {}
  layout(saved || 'studio', false);
  document.querySelectorAll('[data-layout]').forEach(b => b.onclick = () => layout(saved = b.dataset.layout));
  el('enlarge').onclick = () => {
    const open = el('flow').classList.toggle('expanded');
    const title = open ? '收起流程' : '展开流程';
    el('enlarge').title = title;
    el('enlarge').setAttribute('aria-label', title);
    el('enlarge').setAttribute('aria-pressed', open);
  };
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && el('flow').classList.contains('expanded')) el('enlarge').click();
  });
  const links = [...document.querySelectorAll('nav a')];
  const updateNav = () => {
    const inView = links.filter(a => document.querySelector(a.hash).getBoundingClientRect().top < 108);
    const chosen = inView.sort((a,b) => document.querySelector(b.hash).offsetTop - document.querySelector(a.hash).offsetTop)[0] || links[0];
    const hit = links.find(a => a.hash === location.hash && Math.abs(document.querySelector(a.hash).getBoundingClientRect().top - 82) < 2) || chosen;
    links.forEach(a => a.classList.toggle('active', a === hit));
    text('crumbTitle', hit.firstChild.nextSibling.textContent);
  };
  document.addEventListener('scroll', updateNav, {passive:true});
  window.addEventListener('hashchange', updateNav);

  function bar(id, pct, warning = true) {
    el(id).style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
    el(id).classList.toggle('near', warning && pct >= 90);
  }
  const modelNames = { 'gpt-6-luna': 'GPT-6 Luna', 'gpt-6.3-astra': 'GPT-6.3 Astra', 'deepseek-flash': 'DeepSeek Flash' };
  const modelName = a => modelNames[a?.model] || a?.model || '待选择模型';
  const assignedModel = a => a?.model === 'deepseek-flash'
    ? modelName(a) + (a.effort === 'high' ? ' · 高' : '') : 'Codex · ' + modelName(a);
  function element(tag, value, cls) {
    const e = document.createElement(tag);
    e.textContent = value;
    if (cls) e.className = cls;
    return e;
  }
  function showStep(i) {
    el('history').click();
    el('steps').children[i]?.scrollIntoView({block:'center'});
  }
  const stageNames = { plan:'自主规划',
    requirements:'需求', implementation:'实现', tests:'测试', testCases:'用例', review:'复核',
    evidence:'依据', analysis:'分析', outline:'提纲', draft:'成稿', constraints:'核对', deliver:'交付'
  };
  // 长任务只画当前步骤和相邻交接，完整分工始终能从「步骤与证据」展开。
  let teamMark = '';
  function paintTeam(j) {
    const t = j?.team || defaults;
    const key = JSON.stringify([j?.id, j?.turn, j?.state, j?.sent, t.memoryKey, t.recalled, t.saved]);
    if (teamMark === key) return;
    teamMark = key;
    const steps = j?.steps || [];
    el('autoStatus').hidden = t.plan?.strategy !== 'autonomous';
    text('autoStatus', el('autoStatus').hidden ? '' : (t.checks ? 'Astra 验收　' + t.checks :
      t.plan.criteria ? '验收标准　' + t.plan.criteria : '等待 Astra 制定计划'));
    const objective = j?.pins.latest || t.plan?.objective || '';
    el('teamObjective').hidden = !objective;
    text('teamObjective', objective ? (j?.pins.latest ? '最新更正　' : '目标　') + objective : '');
    const count = steps.length === 4 ? 4 : 3;
    const first = Math.max(0, Math.min((j?.index ?? 0) - 1, steps.length - count));
    const nodes = steps.slice(first, first + count).map((step, offset) => {
      const i = first + offset, a = step.assignment, h = step.handoff, live = i === j.index;
      const button = element('button', '', 'teamStep');
      button.type = 'button';
      button.onclick = () => showStep(i);
      button.dataset.runner = a?.executor || '';
      button.dataset.role = a?.role || '';
      button.title = step.goal + (a?.reason ? '\n' + a.reason : '');
      const state = step.verifiedAt ? 'done' : live ? j.state : 'pending';
      button.dataset.phase = state;
      const liveLabel = j.state === 'running' && !j.sent ? '核验额度' : j.state === 'checking' ? '核对回执' : j.label;
      const status = step.verifiedAt ? '已通过' : live ? liveLabel : '等待';
      const role = stageNames[step.stage] || (a?.role === 'review' || i === steps.length - 1 ? '独立复核' : '执行');
      const cap = element('span', String(i + 1).padStart(2, '0') + '  ' + role, 'teamCaption');
      cap.append(element('b', status));
      const hand = h ? '承接第 ' + h.from + ' 步 · #' + h.proof :
        i ? '待交接' : (j.pins.latest ? '最新更正' : t.recalled?.length ? '载入 ' + t.recalled.length + ' 条经验' : '原始指令');
      const input = element('span', hand, 'teamHandoff');
      if (h?.result) input.append(element('span', h.result));
      button.append(cap, element('span', step.goal, 'teamGoal'), element('strong', harness[a?.executor] || '待分配'),
        element('span', assignedModel(a), 'teamModel'), element('span', a?.reason || '', 'teamReason'), input);
      return button;
    });
    el('teamSteps').replaceChildren(...nodes);
    if (!j) {
      el('teamSteps').append(element('div','等待派工 · Codex 与 DSH 分步交接，最后由独立会话复核','empty'));
    }
    const recalled = t.recalled || [], saved = t.saved;
    text('memoryTopic', t.memoryKey ? '项目记忆 · ' + t.memoryKey : '项目记忆已关闭');
    const read = j?.pins.latest && recalled.length ? '更正优先' : !j?.used && !recalled.length ? '待匹配' :
      '读入 ' + recalled.length + ' 条' + (recalled.some(c => c.retired) ? '（已停用）' : '');
    const wrote = saved ? (saved.job !== j.id ? ' · 已去重 #' : ' · 已保存 #') + saved.id +
      (saved.retired ? '（已失效）' : '') : j?.state === 'done' ? ' · 未新增' : '';
    text('memoryStatus', t.memoryKey && j ? read + wrote : '');
    text('memorySample', (!saved?.retired && saved?.lesson) || (!j?.pins.latest && recalled.find(c => !c.retired)?.lesson) || '');
    el('viewMemory').hidden = !saved && !recalled.length;
  }
  function paintFlow(data, j) {
    const c = j?.config || defaults, ctx = j?.context || {};
    const run = c.executor || 'simulation', sim = run === 'simulation';
    const s = j?.state;
    el('flowBoard').hidden = el('flow').querySelector('.leg').hidden = collaborative(run);
    el('teamBoard').hidden = !collaborative(run);
    if (collaborative(run)) paintTeam(j);
    paintChannel('flowChannel', run);
    const active = s === 'queued' ? 1 : s === 'running' ? 2 : s === 'checking' ? 3 : s === 'done' ? 5 : 0;
    const stopped = !!j && !active;
    const at = stopped ? (j.phase === 'checking' ? 3 : j.phase === 'queued' && !j.attempts ? 1 : 2) : active;
    const node = (id, pos, note, unused = false) => {
      const e = el(id);
      e.className = 'node ' + (!j || unused || pos > at ? '' : pos < at ? 'done' : stopped ? 'wait' : 'active');
      e.dataset.unused = unused ? '1' : '';
      e.querySelector('span').textContent = unused ? '未选择' : !j ? '待命' : pos === at && stopped ? j.label : note;
    };
    el('flowBoard').dataset.route = sim ? 'sim' : 'real';
    text('flowMode', (j ? '#' + j.id + ' · ' : '') + labels[run] + (j ? ' · ' + j.label : ' · 待命'));
    node('flowInput', 0, j?.count + ' 步');
    node('flowContext', 1, ctx.last ? fmt(ctx.last) + ' B' : '整理约束');
    const execNote = at > 2 ? '已回执' : at === 2 ? (j?.sent || sim ? '执行中' : '核验额度') : '待派发';
    node('flowCodex', 2, execNote, run !== 'codex');
    node('flowDsh', 2, execNote, run !== 'dsh');
    node('simNode', 2, execNote, !sim);
    node('flowReview', 3, active === 3 ? '核对中' : (j?.verified || 0) + ' 步通过');
    node('flowResult', 4, s === 'done' ? '已保存' : j?.verified ? '已存 ' + j.verified + ' 步' : '等待回执');
    text('flowSession', !j ? '等待第一条指令' : (sim ? '模拟会话 ' + ctx.session : '已派发 ' + ctx.realCalls + ' 次') +
      ' · ' + (s === 'done' ? '全部完成' : '第 ' + (j.index + 1) + ' / ' + j.count + ' 步'));
    text('unitLabel', sim ? '最近输入' : '上轮 token');
    const last = sim ? ctx.last : ctx.lastTotal, max = sim ? c.limit : c.tokenLimit;
    text('tokenValue', fmt(last || 0) + ' / ' + fmt(max) + (sim ? ' B' : ''));
    bar('tokenBar', percent(last,max));
    const wallet = j?.lastDeepSeekQuota || (isWallet(j?.lastQuota) ? j.lastQuota : null);
    el('walletInfo').hidden = run !== 'dual' && !wallet;
    text('walletInfo', el('walletInfo').hidden ? '' : walletText(wallet));
    text('shortLabel', sim ? '已用次数' : run === 'dual' ? 'Codex 短周期已用' : '短周期已用');
    text('weekLabel', sim ? '已验收步骤' : run === 'dual' ? 'Codex 本周已用' : '本周已用');
    if (sim) {
      text('quotaTime', j ? '累计输入 ' + fmt(ctx.total) + ' B' : '本地模拟');
      text('shortValue', fmt(j?.used || 0) + ' / ' + fmt(c.budget));
      text('weekValue', j ? fmt(j.verified) + ' / ' + fmt(j.count) : '等待派工');
      bar('shortBar', percent(j?.used || 0, c.budget));
      bar('weekBar', percent(j?.verified || 0, j?.count), false);
    } else {
      const snapshot = j?.lastQuota || (run === 'dual' ? null : data.costs.realQuota);
      const quota = isWallet(snapshot) ? null : snapshot;
      text('quotaTime', quota ? date(quota.checked) + ' 快照' : '尚无快照');
      for (const key of ['short','week']) {
        text(key+'Value', !quota ? '未核验' : quota[key] == null ? '未提供' : quota[key] + '%');
        bar(key+'Bar', quota?.[key]);
      }
    }
    text('quotaInfo', s === 'waiting' ? (sim ? '模拟退避至 ' + time(j.due) : '达到保留线，重查时间 ' + date(j.due)) :
      sim ? '本地模拟不占订阅额度' : (ctx.unconfirmed ? '尚有 ' + ctx.unconfirmed + ' 次用量未确认' :
      '累计 ' + fmt(ctx.tokenTotal) + ' token · 派发前重新核验'));
    el('quotaInfo').classList.toggle('alert', s === 'waiting' || !!ctx.unconfirmed);
    requestAnimationFrame(draw);
  }

  function list(data) {
    const j = data.job;
    const key = JSON.stringify([j?.id,data.items,expanded]);
    if (lastRows !== key) {
      lastRows = key;
      text('railCount', String(data.pending));
      text('jobCount', '本页 ' + data.items.length + ' 项');
      el('seeAll').hidden = data.items.length <= 5;
      text('seeAll', expanded ? '收起' : '展开');
      const rows = data.items.slice(0,expanded ? 12 : 5).map(item => {
        const btn = element('button','','jobRow'), badge = element('span',item.label,'statePill');
        badge.dataset.state = item.state;
        btn.setAttribute('aria-current', item.id === j?.id);
        btn.title = item.title;
        btn.append(element('span','#'+item.id),element('b',item.title),element('span',labels[item.executor],'runner'),
          element('span',item.verified+'/'+item.count),badge);
        btn.onclick = () => selectJob(item.id);
        return btn;
      });
      el('jobRows').replaceChildren(...(rows.length ? rows : [element('div','暂无本机任务','empty')]));
    }
    const logKey = [j?.id,j?.turn,older].join('#');
    if (lastLog === logKey) return;
    lastLog = logKey;
    el('inspect').disabled = !j;
    const log = (data.events || []).slice(0,5).map(e => {
      const b = element('button','');
      b.append(element('i',''),element('time',time(e.at)),element('span',e.note));
      b.onclick = () => { el('history').click(); showEvidence(e.seq); };
      return b;
    });
    el('recentLog').replaceChildren(...(log.length ? log : [element('div','任务开始后显示每一步记录','empty')]));
  }
  el('seeAll').onclick = () => { expanded = !expanded; list(latest); };
  el('inspect').onclick = () => el('history').click();

  let lastUsage = '';
  function paintUsage(c) {
    const values = [
      ['模型请求次数', c.modelCalls], ['输入 token', c.inputTokens], ['其中缓存', c.cachedInputTokens],
      ['输出 token', c.outputTokens], ['总计 token', c.totalTokens], ['未确认次数', c.unconfirmed]
    ];
    const key = JSON.stringify(values);
    if (key === lastUsage) return;
    lastUsage = key;
    el('costs').replaceChildren(...values.map(([label, n]) => {
      const item = document.createElement('span');
      const value = document.createElement('b');
      item.textContent = label;
      value.textContent = fmt(n);
      item.append(value);
      return item;
    }));
  }

  function paint(data) {
    const enabled = data.mode === 'subscription-first';
    const supportsDual = dualAvailable(data);
    text('modeName', data.trial || hasDual(data) ? supportsDual ? '独立协作可用' : '独立协作已停派' : enabled ? '仅用订阅额度' : '本地模拟');
    text('guideStatus', supportsDual ? '已开启独立协作。' + '可预留 ' + yuan(data.trial.remainingMicros) + '，保留 ' + yuan(data.trial.floorMicros) :
      data.trial ? '已停派 · ' + (data.trial.reason || '请检查余额与预算') :
      enabled ? '已开启订阅通道 · 派发前核验额度' : '当前为本地模拟 · 不调用模型，不扣费');
    el('trialWarning').hidden = !data.trial || supportsDual;
    text('trialWarning', el('trialWarning').hidden ? '' : '独立协作暂停 · ' + (data.trial.reason || '预算配置或剩余额度无法核验'));
    for (const select of [el('executor'), config.elements.executor]) {
      const option = select.querySelector('option[value="dual"]');
      if (hasDual(data) && !option) select.add(new Option(select === el('executor') ? labels.dual : data.executors.dual, 'dual'));
      if (!supportsDual && select.value === 'dual') {
        select.value = 'simulation';
        if (select === config.elements.executor && el('settings').open) el('settings').close();
        text('notice', dualLocked);
      }
      if (!hasDual(data)) option?.remove();
      for (const opt of select.options) opt.disabled = opt.value === 'dual' ? !supportsDual :
        (opt.value !== 'simulation' && (!enabled || !data.executors?.[opt.value]));
    }
    if (defaults.executor !== 'simulation' && (!enabled || !data.executors?.[defaults.executor] ||
        (defaults.executor === 'dual' && !supportsDual))) {
      defaults.executor = 'simulation';
      defaultText();
    }
    el('options').disabled = el('executor').disabled = false;
    el('executor').title = enabled ? '选择执行器' : '如需订阅会话，请先按 README 配置后重启服务';
    const j = data.job;
    current = j;
    instructions = data.instructions;
    latest = data;
    if (defaults.executor === 'dual') paintChannel('composeChannel', defaults.executor);
    if (el('settings').open && config.elements.executor.value === 'dual') applyExecutor();
    list(data);
    const c = data.costs;
    paintUsage(c);
    el('pending').textContent = '调度中 ' + data.pending;
    const pick = el('pick');
    const headings = data.items.map(item => ['#' + item.id + '  ·  ' + item.title, item.id]);
    if (j && !data.items.some(item => item.id === j.id)) headings.unshift(['#' + j.id + '  ·  ' + j.title, j.id]);
    const mark = JSON.stringify(headings);
    if (lastPick !== mark) {
      pick.replaceChildren(...headings.map(([title, id]) => new Option(title, String(id))));
      lastPick = mark;
    }
    pick.disabled = !j;
    el('older').hidden = !data.more;
    el('newer').hidden = !before;
    el('job').hidden = !j;
    el('idle').hidden = !!j;
    paintFlow(data, j);
    const isDual = j?.config.executor === 'dual';
    const locked = isDual ? !supportsDual : !!j && j.config.executor !== 'simulation' && data.mode !== 'subscription-first';
    const lockNote = isDual ? dualLocked : '本地模拟期间，订阅任务只可查看、暂停或取消。请开启订阅后再调整或恢复。';
    root.querySelectorAll('[data-say$="："]').forEach(button => {
      button.disabled = locked;
      button.title = locked ? lockNote : '';
    });
    if (!j) return;
    pick.value = String(j.id);
    const held = !!j.hold;
    el('stage').textContent = j.label;
    el('stage').dataset.state = j.state;
    text('work', '已验 ' + j.verified + '/' + j.count + ' 步 · 尝试 ' + j.attempts + ' 次 · 已用 ' + j.used + '/' + fmt(j.budget) + ' 次');
    el('progress').firstElementChild.style.width = j.verified * 100 / j.count + '%';
    const next = j.after && !j.attempts && j.state === 'queued' ? '依赖 #' + j.after + ' · ' : '';
    const wait = j.state === 'waiting' ? ' · ' + (j.config.executor === 'simulation' ? time(j.due) : date(j.due)) : '';
    text('next', j.uncertain ? '请求已发出，未确认结果和用量。请核对模型用量，避免重复发送。' :
      j.state === 'done' && j.lastResult ? j.lastResult :
      locked && !j.terminal ? lockNote : next + [j.progress.problem, j.next].filter(Boolean).join(' · ') + wait);
    el('resume').disabled = el('edit').disabled = locked || !!j.uncertain || j.sent;
    el('resume').title = locked ? lockNote : '';
    el('edit').title = locked ? lockNote : j.sent ? '本轮已发出，收到回执后可调整' : '';
    el('pause').hidden = j.terminal || held;
    el('resume').hidden = j.terminal || !held;
    el('cancel').hidden = el('edit').hidden = j.terminal;
    if (el('detail').open) paintDetail(data);
  }

  let loading = false;
  async function refresh(id = current?.id) {
    const stamp = ++version;
    loading = true;
    try {
      const data = await api({ id, before, older });
      if (stamp !== version) return;
      for (const [key, map] of [['executor', data.executors], ['route', data.routes], ['scenario', data.scenarios]]) {
        if (!map) continue;
        const select = config.elements[key];
        if (!select.length) select.replaceChildren(...Object.entries(map).filter(([k]) => k !== 'dual').map(([k, v]) => new Option(v, k)));
      }
      paint(data);
      el('connection').classList.toggle('error',!!data.stalled);
      el('connection').innerHTML = data.stalled ? '<i></i>调度异常' : '<i></i>已连接';
      el('queueError').hidden = !data.stalled;
      if (data.stalled) el('queueError').textContent = '队列暂时无法推进，正在重试。请检查磁盘和目录权限。';
      el('send').disabled = false;
    } catch (error) {
      if (stamp !== version) return;
      if (latest) latest.stalled = true;
      el('connection').classList.add('error');
      el('connection').innerHTML = '<i></i>连接中断';
      el('queueError').hidden = false;
      el('queueError').textContent = '队列读不到，稍后重试。' + error.message;
      el('send').disabled = true;
      if (current) el('pick').value = String(current.id);
    } finally {
      if (stamp === version) loading = false;
    }
  }

  async function selectJob(id) {
    if (busy || el('compose').inert) return;
    el('notice').textContent = '';
    el('job').inert = el('compose').inert = true;
    try { await refresh(id); }
    finally { el('job').inert = el('compose').inert = false; }
  }

  function evidenceButton(seq, title) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.event = seq;
    b.textContent = title + ' #' + seq;
    return b;
  }

  el('viewMemory').onclick = () => {
    el('history').click();
    el('memoryList').scrollIntoView({block:'center'});
  };
  function paintMemoryList(j) {
    const t = j.team;
    el('memoryList').hidden = !t?.memoryKey;
    if (!t?.memoryKey) return;
    const rows = [];
    const cards = [...(t.recalled || [])];
    const saved = t.saved;
    const status = saved?.retired || (!saved && cards.some(c => c.retired)) ? '此版本已失效。' :
      saved && saved.job === j.id ? '原文摘录与独立复核一致，已通过验收。' :
      saved || (cards.length && j.state === 'done' && !j.pins.latest) ? '同主题已有规则，未新增记忆。' :
      j.pins.latest ? '更正优先。原文、复核与验收一致后才替换规则。' :
      j.state === 'done' ? '没有新增符合条件的规则。' : '正在核对原文和复核结果。';
    rows.push(element('p', status + ' 仅同名主题读取当前有效规则，停用后不会恢复旧版本。'));
    if (saved?.job === j.id && j.steps.length >= 2) {
      const strip = element('div', '', 'memoryTrace');
      for (const [i, step] of j.steps.slice(-2).entries()) {
        if (!step.assignment || !step.artifact) continue;
        const button = evidenceButton(step.artifact, modelName(step.assignment) + (i ? ' · 复核' : ' · 摘录'));
        strip.append(button);
      }
      if (saved.proof) strip.append(evidenceButton(saved.proof, '本地验收'));
      rows.push(strip);
    }
    if (t.saved && !cards.some(c => c.id === t.saved.id)) cards.push(t.saved);
    for (const card of cards) {
      const row = element('div', '', 'memoryCard');
      const source = card.job ? ' · 任务 #' + card.job + ' · 证据 #' + card.proof : '';
      row.append(element('b', (card === t.saved ? '已保存' : '已读入') + ' #' + card.id + source), element('span', card.lesson));
      if (card.retired || (t.saved && t.saved.id !== card.id)) row.append(element('span', t.saved && t.saved.id !== card.id ? '已替代' : '已停用或替代'));
      else {
        const button = element('button', '停用', 'danger');
        button.type = 'button';
        button.onclick = () => send({action:'retireMemory', id:j.id, memoryId:card.id});
        row.append(button);
      }
      rows.push(row);
    }
    if (cards.some(c => !c.retired)) {
      const help = element('p', '更正规则时，在同主题的未完成任务中点击「调整」，填写「最新更正」。仍需通过复核。', 'memoryTip');
      if (!j.terminal && !j.sent && !j.uncertain && !el('edit').disabled) {
        const edit = element('button', '填写更正', 'link');
        edit.type = 'button';
        edit.onclick = () => {
          el('detail').close();
          preferences(true);
          config.elements.latest.focus();
        };
        help.append(edit);
      }
      rows.push(help);
    }
    el('memoryCards').replaceChildren(...rows);
  }

  function paintDetail(data) {
    const j = data.job;
    const mark = [j.id, j.turn, older, teamMark, el('edit').disabled, data.trial?.remainingMicros].join('/');
    if (mark === lastDetail) return;
    lastDetail = mark;
    el('detailTitle').textContent = '任务 #' + j.id + ' · ' + j.label;
    paintMemoryList(j);
    const ctx = j.context;
    const c = j.config;
    const pin = j.pins;
    const active = ['running', 'checking'].includes(j.state);
    const fileLabels = j.files.map(f => (f.number ? '@' + f.number + ' ' : '') + f.name +
      (active && (!f.number || f.number === j.steps[j.index].number) ? '（占用中）' : ''));
    el('detailResult').hidden = !j.lastResult;
    text('detailResult', j.lastResult || '');
    const quota = isWallet(j.lastQuota) ? null : j.lastQuota;
    el('facts').textContent = [
      (c.executor === 'dual' || isWallet(j.lastQuota)) && walletText(j.lastDeepSeekQuota || j.lastQuota),
      quota && ('Codex 派发前快照　' + (quota.short == null ? '短周期未提供' : '短周期 ' + quota.short + '%，重置 ' + date(quota.shortReset)) + ' · 周额度 ' +
        quota.week + '%，重置 ' + date(quota.weekReset)),
      ctx.realCalls && ('已派发 ' + ctx.realCalls + ' 次 · 输入 ' + fmt(ctx.inputTokens) +
        ' · 缓存 ' + fmt(ctx.cachedInputTokens) + ' · 输出 ' + fmt(ctx.outputTokens) + ' · 未确认 ' + (ctx.unconfirmed || 0) + ' 次'),
      '执行偏好　' + (data.executors?.[c.executor] || labels[c.executor]) + ' · ' + (c.executor === 'simulation' ? data.routes[c.route] + ' · ' + data.scenarios[j.scenario] :
        collaborative(c.executor) ? '按步骤分配模型' : c.route === 'auto' ? 'GPT-6 Luna · 低' : data.routes[c.route]) + (j.after ? ' · 依赖 #' + j.after : ''),
      channel(c.executor) && ('模型通道　' + channel(c.executor)),
      j.team?.plan?.objective && ('任务目标　' + j.team.plan.objective),
      j.team?.plan?.summary && ('Astra 计划　' + j.team.plan.summary),
      j.team?.plan?.criteria && ('验收标准　' + j.team.plan.criteria),
      j.team?.checks && ('Astra 验收　' + j.team.checks),
      j.team && ('项目记忆　' + (j.team.memoryKey || '已关闭')),
      '额度控制　' + j.used + ' / ' + fmt(c.budget) + ' 次 · 每步最多重试 ' + c.retries + ' 次' + (c.executor === 'dual' ? '' : ' · 付费通道禁用'),
      '输入字节　首次 ' + fmt(ctx.first) + ' · 最近 ' + fmt(ctx.last) + ' · 峰值 ' + fmt(ctx.peak) + ' · 当前上限 ' + fmt(c.limit),
      '会话 ' + ctx.session + ' · 累计输入 ' + fmt(ctx.total) + (c.totalLimit != null ? '/' + fmt(c.totalLimit) : '') + ' B · token ' + fmt(ctx.tokenTotal || 0) + (c.totalTokenLimit != null ? '/' + fmt(c.totalTokenLimit) : '') + ' · 已验收 ' + j.index + ' 步' + (j.progress.proof ? ' · 证据 #' + j.progress.proof : ''),
      pin.latest && '最新更正　' + pin.latest, ...pin.additions.map(v => '补充　' + v),
      pin.scope && '范围　' + pin.scope, pin.forbidden && '禁令　' + pin.forbidden, pin.acceptance && '验收　' + pin.acceptance,
      j.files.length && '材料　' + fileLabels.join('、'),
      j.progress.problem, '进度　' + j.next
    ].filter(Boolean).join('\n');
    el('steps').replaceChildren(...j.steps.map((s, i) => {
      const li = document.createElement('li');
      const status = s.verifiedAt ? '已验收' : i === j.index ? j.label : '等第 ' + i + ' 步';
      li.textContent = s.goal + '　' + status + ' · ' + s.attempts + ' 次 ';
      const a = s.assignment;
      if (a) li.append(element('div', [a.role === 'plan' ? '自主规划' : a.role === 'review' ? '独立复核' : '执行', harness[a.executor], assignedModel(a), a.reason].filter(Boolean).join(' · '), 'assignment'));
      if (s.handoff) {
        li.append(evidenceButton(s.handoff.proof, '承接第 ' + s.handoff.from + ' 步'));
        if (s.handoff.result) li.append(element('div', s.handoff.result, 'log'));
      }
      if (s.artifact) li.append(evidenceButton(s.artifact, '产物'));
      if (s.verifiedAt) li.append(evidenceButton(s.verifiedAt, '验收'));
      return li;
    }));
    el('events').replaceChildren(...data.events.map(e => evidenceButton(e.seq, time(e.at) + '　' + e.note)));
    el('previousEvents').disabled = data.events.length < 12;
    el('previousEvents').dataset.seq = data.events.at(-1)?.seq || '';
    el('recentEvents').disabled = !older;
  }

  async function showEvidence(seq) {
    const box = el('evidence');
    box.hidden = false;
    box.dataset.seq = seq;
    const id = current.id;
    try {
      const { event } = await api({ id, event: seq });
      if (id !== current.id || box.dataset.seq !== String(seq)) return;
      const d = event.data;
      const lines = ['#' + seq + '　' + new Date(event.at).toLocaleString() + '　' + event.note];
      if (harness[d.executor]) {
        const deep = d.executor === 'dsh' && (current.config.executor === 'dual' || isWallet(d.quota) || isWallet(d));
        lines.push('执行环境　' + harness[d.executor], '模型通道　' + (deep ? native : channel(d.executor)));
        if (d.model) lines.push(deep ? '充值余额模型　' + assignedModel(d) : '订阅模型　' + modelName(d));
        if (isWallet(d.quota)) lines.push(walletText(d.quota));
        if (deep && d.request) lines.push('回执后余额 ' + yuan(d.billing?.afterMicros) + ' · 余额变化可能包含其他会话的消耗');
      }
      if (d.request) {
        lines.push(d.request.route + ' · 会话 ' + d.session + (d.rotated ? '（新开）' : '') +
          ' · 输入 ' + d.input + ' B（含历史 ' + d.carried + ' B）', '目标　' + d.request.goal);
        if (d.usage) lines.push('真实用量　输入 ' + fmt(d.usage.input) + ' · 缓存 ' + fmt(d.usage.cached) + ' · 输出 ' + fmt(d.usage.output) + ' · 总计 ' + fmt(d.usage.total));
        if (d.sessionId) lines.push('会话　' + d.sessionId);
        if (d.output?.proof) lines.push('模拟凭据　' + d.output.proof);
        if (d.output?.repairedFrom) lines.push('返工依据　#' + d.output.repairedFrom);
      } else if (d.artifact) lines.push('核对产物 #' + d.artifact + ' · ' + d.route);
      // 金额已单独展示，原始账号信息和账单对象不重复展开。
      const visible = (key, value) => /^(account|user|profile|email|mobile|phone|contact|authorization|credentials|cookie|api[_-]?key|token)(?:[_-]?id)?$/i.test(key) ||
        key === 'billing' || (key === 'quota' && isWallet(value)) ? undefined : value;
      box.textContent = lines.join('\n') + '\n\n' + JSON.stringify(d, visible, 2);
    } catch (err) { box.textContent = err.message; }
    box.scrollIntoView({ block: 'nearest' });
  }

  function preferences(edit) {
    editing = edit ? { id: current.id, revision: current.revision } : null;
    const values = edit ? { ...current.config, ...current.pins, additions: current.pins.additions.join('\n') } : defaults;
    document.querySelectorAll('[data-new]').forEach(node => node.hidden = edit);
    document.querySelectorAll('[data-edit]').forEach(node => node.hidden = !edit);
    for (const field of config.elements) {
      if (field.name) {
        field.disabled = !!field.closest('[hidden]');
        field.value = values[field.name] ?? '';
      }
    }
    el('settingsTitle').textContent = edit ? '调整任务 #' + current.id : '派工设置';
    el('settingsNote').textContent = edit ? '仅影响尚未验收的步骤。暂停后需手动恢复。' : '只用于下一次派工';
    el('settingsError').textContent = '';
    config.elements.executor.disabled = edit;
    const key = edit ? current.team?.memoryKey : defaults.memoryKey;
    el('memoryOn').checked = !!key;
    config.elements.memoryKey.value = key || '';
    applyExecutor();
    el('settings').showModal();
  }

  function applyMemory() {
    const team = collaborative(config.elements.executor.value);
    const key = config.elements.memoryKey;
    const enabled = el('memoryOn').checked;
    el('memoryFields').hidden = !team;
    el('memoryOn').disabled = !team || !!editing;
    key.disabled = !team || !!editing || !enabled;
    key.hidden = !enabled;
    key.required = !key.disabled;
    if (!enabled) key.value = '';
  }
  el('memoryOn').onchange = () => {
    applyMemory();
    if (el('memoryOn').checked) config.elements.memoryKey.focus();
  };
  el('setMemory').onclick = () => {
    preferences(false);
    el('memoryOn').focus();
  };
  function applyExecutor() {
    const real = config.elements.executor.value !== 'simulation';
    const team = collaborative(config.elements.executor.value);
    config.elements.route.disabled = team;
    if (team) config.elements.route.value = 'auto';
    applyMemory();
    const scenario = config.elements.scenario;
    el('scenarioLabel').hidden = !!editing || real;
    scenario.disabled = !!editing || real;
    const option = config.elements.route.querySelector('[value=flash]');
    if (option) option.disabled = real;
    if (real && config.elements.route.value === 'flash') config.elements.route.value = 'auto';
    text('execHint', team ? channel(config.elements.executor.value) + '\n仅处理合成文本。按步骤自动选模型并交接，追加独立复核。精确结果只核对最后一项工作和复核结果。token 按预估检查，超限后停止后续派发。' :
      real ? channel(config.elements.executor.value) + '\n只发送合成文本。自动模式使用 Codex 的 GPT-6 Luna。token 预算按预估检查，实际超限后停止后续派发。' :
      latest?.mode === 'subscription-first' ? '本地模拟不调用模型，不读取真实文件。' :
      '模拟只核对流程和回执，不调用模型或读取文件。使用 Codex 或 DSH 前，请按 README 配置订阅并重启工作台。');
  }
  config.elements.executor.onchange = applyExecutor;
  el('executor').onchange = e => {
    defaults.executor = e.target.value;
    if (defaults.executor !== 'simulation') {
      defaults.scenario = 'normal';
      if (defaults.route === 'flash') defaults.route = 'auto';
    }
    defaultText();
    if (latest && !current) paintFlow(latest);
  };
  function teamConsent(key) {
    return '\n各执行会话会交接结果。' + (key ? '同意读入「' + key + '」主题的经验，将核验过的规则保存到本机，并提供给后续启用同一主题的会话。' : '项目记忆已关闭。');
  }

  async function send(payload, clear = false) {
    if (busy) return;
    const retire = payload.action === 'retireMemory';
    const output = retire ? el('memoryNotice') : el('settings').open ? el('settingsError') : el('notice');
    output.classList.remove('error');
    busy = true;
    ++version;
    loading = false;
    el('queue').inert = el('localQueue').inert = el('activity').inert = true;
    root.setAttribute('aria-busy', 'true');
    const initialTrial = latest?.trial;
    try {
      if (retire && !await window.__uiConfirm('停用后，新任务不再读取这条经验。正在使用它的任务可能暂停，需要重新创建。已发出的请求和历史证据保留。', {
        title: '停用记忆 #' + payload.memoryId, ok: '确认停用'
      })) return;
      if (payload.action === 'cancel' || (payload.action === 'say' && instructions[payload.text] === 'cancel')) {
        if (!current) throw new Error('请先选择任务');
        if (!await window.__uiConfirm('已有证据会保留，取消后不能再恢复。', { title: '取消任务 #' + current.id, ok: '确认取消' })) return;
      }
      const action = payload.action === 'say' ?
        (/^(补充|追加|更正)[：:\s]/.test(payload.text) ? 'update' : instructions[payload.text]) : payload.action;
      if (current && current.config.executor !== 'simulation' && ['update', 'resume'].includes(action)) {
        const isDual = current.config.executor === 'dual';
        if (isDual && !dualAvailable(latest)) throw new Error(dualLocked);
        if (latest.mode !== 'subscription-first') throw new Error('本地模拟期间，订阅任务只可查看、暂停或取消。');
        const resume = action === 'resume';
        const title = (resume ? '恢复' : '调整') + (isDual ? '独立协作任务 #' : '订阅任务 #') + current.id;
        if (!await window.__uiConfirm('后续派发会发送任务要求与所填材料，请确认没有凭据或隐私数据。' +
          '\n' + channel(current.config.executor) + (current.team ? teamConsent(current.team.memoryKey) : ''), {
            title, ok: isDual ? '允许使用充值余额' : resume ? '确认恢复' : '确认调整'
          })) return;
        if (isDual) payload.confirmRecharge = true;
      }
      if (payload.action === 'create' && payload.executor !== 'simulation') {
        const n = payload.budget == null ? '未知' : payload.budget;
        const isDual = payload.executor === 'dual';
        if (isDual && !dualAvailable(latest)) throw new Error(dualLocked);
        const team = collaborative(payload.executor);
        if (isDual && el('autonomous').checked) payload.autonomous = true;
        const scope = payload.autonomous ? 'Astra 根据目标规划并验收，DSH 用 DeepSeek Flash 执行一项工作，其余交给 GPT-6 Luna。' : team ? '根据目标拆分合成任务并追加独立复核。' : '只发送当前任务与所填合成材料。';
        if (!await window.__uiConfirm(scope + '请确认没有凭据或隐私数据。最多派发 ' + n +
          ' 次。额度无法核验时停止。\n' + channel(payload.executor) +
          (team ? teamConsent(payload.memoryKey) : ''), {
            title: isDual ? '自动协作将使用 DeepSeek 充值余额' : team ? '使用 Codex 与 DSH 自动协作' : '使用 ' + labels[payload.executor] + ' 独立会话',
            ok: isDual ? '允许使用充值余额' : '确认派发'
          })) return;
        if (isDual) payload.confirmRecharge = true;
      }
      // 确认期间服务可能重启或额度已被其他任务占用。不沿用旧配置下的许可。
      if (payload.confirmRecharge) {
        const checked = await api({ id: payload.id });
        const changed = !dualAvailable(checked) || ['capMicros', 'floorMicros', 'remainingMicros', 'expires']
          .some(key => initialTrial?.[key] !== checked.trial[key]);
        if (changed || (payload.id != null && checked.job?.config?.executor !== 'dual')) {
          await refresh();
          throw new Error('独立协作额度或配置发生变化，未提交。请重新核对。');
        }
      }
      const fingerprint = JSON.stringify(payload);
      if (retry?.fingerprint !== fingerprint) retry = { fingerprint, key: crypto.randomUUID() };
      const result = await api({}, { ...payload, key: retry.key });
      retry = null;
      const created = payload.action === 'create';
      if (created) {
        before = undefined;
        defaults = { ...initial };
        defaultText();
      }
      older = undefined;
      if (clear && el('request').value.trim() === payload.text) el('request').value = '';
      if (el('settings').open) el('settings').close();
      if (retire) output.textContent = '记忆 #' + payload.memoryId + ' 已停用';
      else el('notice').textContent = created ? '任务 #' + result.id + ' 已加入本机队列' :
        result.mode ? '查询未调用模型 · ' + (result.job ? result.job.label + ' · 已用 ' + result.job.used + '/' + fmt(result.job.budget) + ' 次' : '暂无任务') : '任务 #' + result.id + ' 已更新';
      await refresh(result.id ?? current?.id);
    } catch (error) {
      output.classList.add('error');
      output.textContent = error.message;
    } finally {
      busy = false;
      el('queue').inert = el('localQueue').inert = el('activity').inert = false;
      root.removeAttribute('aria-busy');
    }
  }

  config.onsubmit = e => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(config));
    if (!editing && collaborative(values.executor)) {
      values.memoryKey ??= '';
      if (el('memoryOn').checked && !/^[\p{Script=Han}a-zA-Z0-9_.-]{1,48}$/u.test(values.memoryKey)) {
        text('settingsError', '主题名限 1–48 个汉字、字母、数字或 . _ -');
        config.elements.memoryKey.focus();
        return;
      }
    }
    for (const k of ['budget', 'limit', 'totalLimit', 'retries', 'after', 'tokenLimit', 'totalTokenLimit']) {
      if (k in values) values[k] = values[k] === '' ? null : Number(values[k]);
    }
    if (editing) {
      values.additions = values.additions.split('\n').filter(Boolean);
      send({ action: 'update', ...editing, ...values });
    } else {
      defaults = { ...initial, ...values };
      defaultText();
      if (!current && latest) paintFlow(latest);
      el('settings').close();
    }
  };
  // 预览拥有自己的合成状态。不会读写草稿、当前任务、账号或持久记忆。
  function setupTour() {
    const demo = el('walkthrough');
    const stages = [
      ['自主规划', 'Codex', 'GPT-6.3 Astra', '拆解目标，确定验收标准', '验收标准', '导出文件中只露出订单编号的后四位。先列字段，再设计脱敏和测试。'],
      ['梳理字段', 'DSH SDK', 'DeepSeek Flash', '从需求中提取字段和限制', '交给 GPT 的规则', '订单编号必须脱敏。订单金额和下单日期按原样导出。'],
      ['设计导出', 'Codex', 'GPT-6 Luna', '按规则编写逻辑和用例', '脱敏示例', 'ORD24153682 → •••••••3682。只对导出副本隐藏前七位，保留原订单。'],
      ['独立验收', 'Codex', 'GPT-6.3 Astra', '新会话对照原目标验收', '验收通过', '导出结果为 •••••••3682，前七位已隐藏。原订单未改动，规则可以复用。']
    ];
    const steps = stages.map(([title, runner, model, reason], i) => {
      const b = element('button', '', 'sampleStage');
      b.dataset.family = runner === 'DSH SDK' ? 'dsh' : 'codex';
      b.append(element('span', '0' + (i+1) + '   ' + title), element('strong', runner),
        element('b', model), element('small', reason));
      b.onclick = () => { stop(); highlight(i); };
      return b;
    });
    el('sampleSteps').replaceChildren(...steps);
    let timer, corrected = false;
    function stop() {
      clearTimeout(timer);
      timer = undefined;
      el('replay').lastChild.textContent = '播放分工';
      el('replay').querySelector('use').setAttribute('href', '#i-play');
    }
    function highlight(i) {
      steps.forEach((s, k) => {
        s.setAttribute('aria-pressed', i === k);
        s.classList.toggle('passed', k < i);
      });
      const entry = stages[i];
      el('sampleProof').replaceChildren(element('b', entry[4]), element('span', entry[5]));
    }
    function play(i) {
      highlight(i);
      if (i === steps.length-1) return stop();
      el('replay').lastChild.textContent = '暂停播放';
      el('replay').querySelector('use').setAttribute('href', '#i-pause');
      timer = setTimeout(() => play(i+1), 1800);
    }
    el('replay').onclick = () => {
      if (timer !== undefined) stop();
      else play(0);
    };
    function recall(mode) {
      const retired = mode === 'retired';
      if (mode === 'saved') corrected = false;
      if (mode === 'corrected') corrected = true;
      el('again').disabled = retired;
      el('correct').disabled = corrected || retired;
      el('retireSample').disabled = retired;
      el('newSession').disabled = retired;
      const lesson = corrected ? '订单编号只保留后三位' : '订单编号只保留后四位';
      if (mode === 'reuse') {
        el('sampleRecall').replaceChildren(element('b', 'DeepSeek 新会话 · ' + lesson),
          element('span', corrected ? 'ORD49867125 → ••••••••125' : 'ORD49867125 → •••••••7125'));
        return;
      }
      const note = { saved:'两方已核验', corrected:'更正后已复核，旧规则失效', duplicate:'重复规则未新增',
        retired:'已停用，旧版本不会恢复' }[mode];
      el('sampleRecall').replaceChildren(element('b', retired ? '下次不带入规则' : '下次只带入「' + lesson + '」'), element('span', note));
    }
    const reset = () => recall('saved');
    el('newSession').onclick = () => recall('reuse');
    el('again').onclick = () => recall('duplicate');
    el('correct').onclick = () => recall('corrected');
    el('retireSample').onclick = () => recall('retired');
    el('restoreSample').onclick = reset;
    demo.onclose = stop;
    el('tour').onclick = () => {
      reset();
      highlight(0);
      demo.showModal();
      demo.scrollTop = 0;
    };
  }
  setupTour();
  el('guide').onclick = () => el('onboard').showModal();
  el('guideDemo').onclick = () => { el('onboard').close(); el('tour').click(); };
  el('example').onclick = async () => {
    const box = el('request');
    if (box.value.trim() && !await window.__uiConfirm('替换当前草稿与下次派工设置，使用本地模拟。', {
      title: '填入示例', ok: '替换草稿'
    })) return;
    defaults = { ...initial, scenario: 'fix', acceptance: '每一步均提供可核对的回执' };
    defaultText();
    box.value = '整理新功能的用户反馈\n归纳三个优先改进项\n拟一份下周迭代计划';
    text('notice', '本地模拟 · 首次验收失败后自动返工。点击发送指令开始。');
    box.focus();
    if (latest && !current) paintFlow(latest);
  };
  el('request').onkeydown = e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && !el('send').disabled) {
      e.preventDefault();
      el('compose').requestSubmit();
    }
  };
  el('compose').onsubmit = e => {
    e.preventDefault();
    const text = el('request').value.trim();
    if (!text) return;
    const local = Object.hasOwn(instructions, text) || /^(补充|追加|更正)[：:\s]/.test(text);
    send(local ? { action: 'say', text, id: current?.id, revision: current?.revision } :
      { action: 'create', text, ...defaults }, true);
  };
  root.querySelectorAll('[data-say]').forEach(button => button.addEventListener('click', () => {
    const text = button.dataset.say || '';
    const box = el('request');
    if ((text === '状态' || text === '剩余额度') && box.value.trim()) {
      send({ action: 'say', text, id: current?.id });
      return;
    }
    box.value = text.endsWith('：') ? text + box.value.replace(/^(补充|更正)：/, '') : text;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }));
  for (const action of ['pause', 'resume', 'cancel']) el(action).onclick = () => send({ action, id: current.id });
  el('options').onclick = () => preferences(false);
  el('edit').onclick = () => preferences(true);
  el('history').onclick = () => {
    el('evidence').hidden = true;
    lastDetail = '';
    text('memoryNotice', '');
    el('detail').showModal();
    paintDetail(latest);
    refresh();
  };
  el('detail').onclose = () => { older = undefined; };
  el('lookup').onsubmit = e => { e.preventDefault(); showEvidence(e.target.elements[0].value); };
  document.addEventListener('click', e => {
    if (e.target.closest('[data-close]')) e.target.closest('dialog').close();
    if (e.target.dataset.event) showEvidence(e.target.dataset.event);
  });
  el('pick').onchange = e => selectJob(Number(e.target.value));
  el('newer').onclick = () => { before = undefined; selectJob(null); };
  el('older').onclick = () => { before = Number(el('pick').options[el('pick').length - 1].value); selectJob(null); };
  el('previousEvents').onclick = () => { older = Number(el('previousEvents').dataset.seq); refresh(); };
  el('recentEvents').onclick = () => { older = undefined; refresh(); };
  el('auto').addEventListener('change', () => { if (el('auto').checked && !busy) { refresh(); } });
  defaultText();
  refresh();
  setInterval(() => {
    if (!busy && !loading && !document.hidden && el('auto').checked) refresh();
  }, 1500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !busy) refresh(); });
})();
