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

  const labels = { simulation: '本地模拟', codex: 'Codex', dsh: 'DSH' };
  let latest, expanded = false, view, drawn = '', lastRows = '', lastLog = '';
  const percent = (n, max) => max ? Math.min(100, n * 100 / max) : 0;
  const date = ms => new Date(ms).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  });
  const text = (id, val) => {
    const x = el(id);
    if (x.textContent !== val) x.textContent = val;
  };
  function defaultText() {
    const real = defaults.executor !== 'simulation';
    el('executor').value = defaults.executor;
    text('defaults', (real ? '仅合成文本 · ' : '') +
      (defaults.budget == null ? '次数未知' : '最多 ' + defaults.budget + ' 次') + ' · 重试 ' + defaults.retries + ' 次');
    el('request').placeholder = real ? '只输入可发给订阅模型的合成材料，禁止填写凭据或隐私数据。\n每行一步，Ctrl + Enter 发送' :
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
  function paintFlow(data, j) {
    const c = j?.config || defaults, ctx = j?.context || {};
    const run = c.executor || 'simulation', sim = run === 'simulation';
    const s = j?.state;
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
    text('shortLabel', sim ? '已用次数' : '短周期已用');
    text('weekLabel', sim ? '已验收步骤' : '本周已用');
    if (sim) {
      text('quotaTime', j ? '累计输入 ' + fmt(ctx.total) + ' B' : '本地模拟');
      text('shortValue', fmt(j?.used || 0) + ' / ' + fmt(c.budget));
      text('weekValue', j ? fmt(j.verified) + ' / ' + fmt(j.count) : '等待派工');
      bar('shortBar', percent(j?.used || 0, c.budget));
      bar('weekBar', percent(j?.verified || 0, j?.count), false);
    } else {
      const quota = j?.lastQuota || data.costs.realQuota;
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
    const make = (tag, value, cls) => {
      const e = document.createElement(tag);
      e.textContent = value;
      if (cls) e.className = cls;
      return e;
    };
    if (lastRows !== key) {
      lastRows = key;
      text('railCount', String(data.pending));
      text('jobCount', '本页 ' + data.items.length + ' 项');
      el('seeAll').hidden = data.items.length <= 5;
      text('seeAll', expanded ? '收起' : '展开');
      const rows = data.items.slice(0,expanded ? 12 : 5).map(item => {
        const btn = make('button','','jobRow'), badge = make('span',item.label,'statePill');
        badge.dataset.state = item.state;
        btn.setAttribute('aria-current', item.id === j?.id);
        btn.title = item.title;
        btn.append(make('span','#'+item.id),make('b',item.title),make('span',labels[item.executor],'runner'),
          make('span',item.verified+'/'+item.count),badge);
        btn.onclick = () => selectJob(item.id);
        return btn;
      });
      el('jobRows').replaceChildren(...(rows.length ? rows : [make('div','暂无本机任务','empty')]));
    }
    const logKey = [j?.id,j?.turn,older].join('#');
    if (lastLog === logKey) return;
    lastLog = logKey;
    el('inspect').disabled = !j;
    const log = (data.events || []).slice(0,5).map(e => {
      const b = make('button','');
      b.append(make('i',''),make('time',time(e.at)),make('span',e.note));
      b.onclick = () => { el('history').click(); showEvidence(e.seq); };
      return b;
    });
    el('recentLog').replaceChildren(...(log.length ? log : [make('div','任务开始后显示每一步记录','empty')]));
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
    text('modeName', enabled ? '仅用订阅额度' : '本地模拟');
    for (const select of [el('executor'), config.elements.executor]) {
      for (const opt of select.options) opt.disabled = !enabled && opt.value !== 'simulation';
    }
    if (!enabled && defaults.executor !== 'simulation') {
      defaults.executor = 'simulation';
      defaultText();
    }
    el('options').disabled = el('executor').disabled = false;
    el('executor').title = enabled ? '选择执行器' : '如需订阅会话，请先按 README 配置后重启服务';
    const j = data.job;
    current = j;
    instructions = data.instructions;
    latest = data;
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
    const locked = !!j && j.config.executor !== 'simulation' && data.mode !== 'subscription-first';
    const lockNote = '本地模拟期间，订阅任务只可查看、暂停或取消。请开启订阅后再调整或恢复。';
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
    text('next', j.uncertain ? '请求已发出，未确认结果和用量。请核对订阅记录，避免重复发送。' :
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
        if (!select.length) select.replaceChildren(...Object.entries(map).map(([k, v]) => new Option(v, k)));
      }
      paint(data);
      el('connection').classList.toggle('error',!!data.stalled);
      el('connection').innerHTML = data.stalled ? '<i></i>调度异常' : '<i></i>已连接';
      el('queueError').hidden = !data.stalled;
      if (data.stalled) el('queueError').textContent = '队列暂时无法推进，正在重试。请检查磁盘和目录权限。';
      el('send').disabled = false;
    } catch (error) {
      if (stamp !== version) return;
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

  function paintDetail(data) {
    const j = data.job;
    const mark = [j.id, j.turn, older].join('/');
    if (mark === lastDetail) return;
    lastDetail = mark;
    el('detailTitle').textContent = '任务 #' + j.id + ' · ' + j.label;
    const ctx = j.context;
    const c = j.config;
    const pin = j.pins;
    const active = ['running', 'checking'].includes(j.state);
    const fileLabels = j.files.map(f => (f.number ? '@' + f.number + ' ' : '') + f.name +
      (active && (!f.number || f.number === j.steps[j.index].number) ? '（占用中）' : ''));
    el('detailResult').hidden = !j.lastResult;
    text('detailResult', j.lastResult || '');
    const quota = j.lastQuota;
    el('facts').textContent = [
      quota && ('派发前快照　' + (quota.short == null ? '短周期未提供' : '短周期 ' + quota.short + '%，重置 ' + date(quota.shortReset)) + ' · 周额度 ' +
        quota.week + '%，重置 ' + date(quota.weekReset)),
      ctx.realCalls && ('已派发 ' + ctx.realCalls + ' 次 · 输入 ' + fmt(ctx.inputTokens) +
        ' · 缓存 ' + fmt(ctx.cachedInputTokens) + ' · 输出 ' + fmt(ctx.outputTokens) + ' · 未确认 ' + (ctx.unconfirmed || 0) + ' 次'),
      '执行偏好　' + (data.executors?.[c.executor] || c.executor) + ' · ' + (c.executor === 'simulation' ? data.routes[c.route] + ' · ' + data.scenarios[j.scenario] :
        c.route === 'auto' ? 'GPT-6 Luna · 低' : data.routes[c.route]) + (j.after ? ' · 依赖 #' + j.after : ''),
      '额度控制　' + j.used + ' / ' + fmt(c.budget) + ' 次 · 每步最多重试 ' + c.retries + ' 次 · 付费通道禁用',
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
      if (d.request) {
        lines.push(d.request.route + ' · 会话 ' + d.session + (d.rotated ? '（新开）' : '') +
          ' · 输入 ' + d.input + ' B（含历史 ' + d.carried + ' B）', '目标　' + d.request.goal);
        if (d.usage) lines.push('真实用量　输入 ' + fmt(d.usage.input) + ' · 缓存 ' + fmt(d.usage.cached) + ' · 输出 ' + fmt(d.usage.output) + ' · 总计 ' + fmt(d.usage.total));
        if (d.executor) lines.push('执行器　' + d.executor + (d.sessionId ? ' · 会话 ' + d.sessionId : ''));
        if (d.output.proof) lines.push('模拟凭据　' + d.output.proof);
        if (d.output.repairedFrom) lines.push('返工依据　#' + d.output.repairedFrom);
      } else if (d.artifact) lines.push('核对产物 #' + d.artifact + ' · ' + d.route);
      box.textContent = lines.join('\n') + '\n\n' + JSON.stringify(d, null, 2);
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
    applyExecutor();
    el('settings').showModal();
  }

  function applyExecutor() {
    const real = config.elements.executor.value !== 'simulation';
    const scenario = config.elements.scenario;
    el('scenarioLabel').hidden = !!editing || real;
    scenario.disabled = !!editing || real;
    const option = config.elements.route.querySelector('[value=flash]');
    if (option) option.disabled = real;
    if (real && config.elements.route.value === 'flash') config.elements.route.value = 'auto';
    text('execHint', real ? '只发送合成文本。自动选择 GPT-6 Luna。DSH 与 Codex 共用同一订阅。token 预算按预估检查，实际超限后停止后续派发。' :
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
  async function send(payload, clear = false) {
    if (busy) return;
    const output = el('settings').open ? el('settingsError') : el('notice');
    output.classList.remove('error');
    busy = true;
    ++version;
    loading = false;
    el('queue').inert = el('localQueue').inert = el('activity').inert = true;
    root.setAttribute('aria-busy', 'true');
    try {
      if (payload.action === 'cancel' || (payload.action === 'say' && instructions[payload.text] === 'cancel')) {
        if (!current) throw new Error('请先选择任务');
        if (!await window.__uiConfirm('已有证据会保留，取消后不能再恢复。', { title: '取消任务 #' + current.id, ok: '确认取消' })) return;
      }
      const action = payload.action === 'say' ?
        (/^(补充|追加|更正)[：:\s]/.test(payload.text) ? 'update' : instructions[payload.text]) : payload.action;
      if (current && current.config.executor !== 'simulation' && ['update', 'resume'].includes(action)) {
        if (latest.mode !== 'subscription-first') throw new Error('本地模拟期间，订阅任务只可查看、暂停或取消。');
        const resume = action === 'resume';
        const title = (resume ? '恢复' : '调整') + '订阅任务 #' + current.id;
        if (!await window.__uiConfirm('这项任务使用 ' + labels[current.config.executor] +
          ' 订阅会话。后续派发会发送任务要求与所填材料，请确认没有凭据或隐私数据。', {
            title, ok: resume ? '确认恢复' : '确认调整'
          })) return;
      }
      if (payload.action === 'create' && payload.executor !== 'simulation') {
        const n = payload.budget == null ? '未知' : payload.budget;
        if (!await window.__uiConfirm('只发送当前任务与所填合成材料。请确认没有凭据或真实隐私数据。最多派发 ' + n +
          ' 次，DSH 与 Codex 共用 ChatGPT 订阅。无法核验时停止。', {title:'使用 ' + labels[payload.executor] + ' 独立会话',ok:'确认派发'})) return;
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
      el('notice').textContent = created ? '任务 #' + result.id + ' 已加入本机队列' :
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
    el('detail').showModal();
    refresh();
  };
  el('detail').onclose = () => { older = undefined; };
  el('lookup').onsubmit = e => { e.preventDefault(); showEvidence(e.target.elements[0].value); };
  document.addEventListener('click', e => {
    if (e.target.matches('[data-close]')) e.target.closest('dialog').close();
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
