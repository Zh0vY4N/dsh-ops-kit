// 官方 DSH SDK 负责登录鉴权。控制器只接收余额、请求大小、用量与交付文本。
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { Gate, guard, localPath, rpc, workspace } from './runtime.mjs';
import { budget, policy, outputLimit } from './deepseek-budget.mjs';

const provider = 'deepseek-account', model = 'deepseek-flash', effort = 'high';
const restricted = ['llm-deepseek', 'mcp-resources', 'persistent-pwsh', 'persistent-bash', 'terminal-pwsh', 'terminal-bash',
  'pty', 'subprocess', 'llm-retry', 'session-log-deepseek', 'plugin-package-inventory-deepseek', 'sessions'];
const patch = (plugin, home) => restricted.map(id => '- id: ' + id + '\n  disabled: true\n').join('') +
  '- insert:\n' + [
    ['credentials','@deepseek-ai/dsh-credentials-local',{dshHome:home, watch:false}],
    ['authorization','@deepseek-ai/dsh-authorization'],
    ['deepseek-account','@deepseek-ai/dsh-deepseek-account-platform'],
    ['llm-deepseek-account','@deepseek-ai/dsh-llm-deepseek-account',{baseURL:'https://api.deepseek.com/anthropic'}],
    ['ops-kit-balance',plugin]
  ].map(([id,name,config]) => '    - ' + JSON.stringify({id,name,config}) + '\n').join('');

function installation(settings) {
  const reason = '需要 Node 24 和官方 @deepseek-ai/dsh 0.2.0-rc.2 的完整独立安装';
  guard(process.versions.node.split('.')[0] === '24', reason);
  const pkg = localPath(process.env.DSH_OPS_DSH_DIR, reason);
  const codexReason = '请配置 Codex 官方可执行文件和独立的 ChatGPT 登录目录';
  const codexHome = localPath(process.env.DSH_OPS_CODEX_HOME, codexReason);
  const codexBin = localPath(process.env.DSH_OPS_CODEX_BIN, codexReason, false);
  guard(path.basename(codexBin) === (process.platform === 'win32' ? 'codex.exe' : 'codex') &&
    path.relative(codexHome, settings.home), codexReason);
  const accountReason = '请在独立的 DSH_OPS_DSH_HOME 内通过 DSH 官方账号服务登录';
  // 只核对文件类型和路径。由官方插件解析，不加载登录目录中的任何其他配置。
  const file = localPath(path.join(settings.home, '.credentials.yaml'), accountReason, false);
  const stat = fs.lstatSync(file);
  guard(stat.nlink === 1 && stat.size > 0, accountReason);
  try {
    for (const suffix of ['', '-sdk-minimal','-sdk-jsonrpc-server','-credentials-local','-authorization',
      '-deepseek-account-platform','-llm-deepseek-account','-llm-deepseek']) {
      const name = '@deepseek-ai/dsh' + suffix;
      const folder = suffix ? path.join(pkg, 'node_modules', name) : pkg;
      const manifest = localPath(path.join(folder,'package.json'), reason, false);
      const info = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      guard(info.name === name && info.version === '0.2.0-rc.2', reason);
    }
    return { entry:localPath(path.join(pkg,'lib/bin.js'), reason, false), pkg, file };
  } catch { throw new Gate(reason); }
}

// Cordis 按 Node 查找规则逐层检查依赖清单。只开放代码、依赖查找路径、临时工作目录
// 和专用账号文档的只读权限，不开放整个用户目录或面板账本。
function readAccess({pkg, file}, dir) {
  const entries = new Set([pkg, file, dir, import.meta.dirname]);
  const bin = path.dirname(process.execPath);
  for (const location of [...entries, bin]) {
    guard(!location.includes('*'), '隔离路径不能包含通配符');
  }
  for (const root of [dir, pkg, import.meta.dirname]) {
    for (let current = root; ; current = path.dirname(current)) {
      entries.add(path.join(current,'node_modules','*'));
      entries.add(path.join(current,'package.json'));
      if (path.dirname(current) === current) break;
    }
  }
  entries.add(path.resolve(bin, process.platform === 'win32' ? 'lib/node/*' : '../lib/node/*'));
  return [...entries].map(location => '--allow-fs-read=' + location);
}

// 只检查本机配置、软件版本和预留账本，不登录、查询余额或调用模型。
export function trialStatus(folder) {
  let ledger;
  try {
    const settings = policy(folder);
    installation(settings);
    ledger = budget(settings, true);
    return ledger.status();
  } catch (error) {
    return { reason:error instanceof Gate ? error.message : '无法核实 DeepSeek 账号环境或预算' };
  } finally { ledger?.close(); }
}

function open(base, signal, prompt, settings, expires) {
  signal.throwIfAborted();
  const installed = installation(settings);
  const work = workspace(base);
  const { dir, env } = work;
  env.DSH_HOME = path.join(dir, 'home');
  env.DSH_SYSTEM_PROMPT = '只读处理当前文本，不使用工具。';
  env.DSH_OPS_FLOOR = String(settings.floorMicros);
  env.DSH_OPS_EXPIRES = String(expires);
  env.DSH_OPS_PROMPT_HASH = createHash('sha256').update(prompt).digest('hex');
  const overlay = path.join(dir, 'session.yml');
  const plugin = new URL('./deepseek-gate.mjs', import.meta.url).href;
  let read;
  try {
    read = readAccess(installed, dir);
    fs.writeFileSync(overlay, patch(plugin,settings.home), {flag:'wx', mode:0o600});
  } catch {
    work.cleanup();
    throw new Gate('DSH 独立会话配置写入失败');
  }
  // Cordis 模块加载器需要原生扩展。只信任指定版本的官方本地安装。
  const peer = rpc(process.execPath, ['--permission','--allow-addons',...read,'--allow-fs-write='+dir,
    '--import',plugin,installed.entry,'--profile','sdk-minimal','--patch',overlay],work,signal,true);
  const abort = Promise.withResolvers();
  abort.promise.catch(()=>{});
  const messages = new Map([['ready',Promise.withResolvers()],['prepared',Promise.withResolvers()]]);
  peer.child.on('message', msg => {
    if (messages.has(msg?.type)) {
      messages.get(msg.type).resolve(msg);
    } else {
      const reason = ['login','size','model','context','prompt','permit','destination','balance','account','redirect'].includes(msg?.reason)
        ? msg.reason : 'sdk';
      abort.reject(new Gate('DSH 账号核验或请求受阻（'+ reason +'），未切换服务'));
    }
  });
  const race = promise => Promise.race([promise,peer.dead,abort.promise]);
  const send = msg => peer.child.send(msg, err => {
    if (err) abort.reject(new Gate('DSH 账号通道不可用'));
  });
  async function balance() {
    const pending = Promise.withResolvers();
    messages.set('balance',pending);
    send({type:'balance'});
    const {micros} = await race(pending.promise);
    messages.delete('balance');
    guard(Number.isSafeInteger(micros) && micros >= 0, '无法核实充值余额');
    return micros;
  }
  async function initialize() {
    const init = await race(peer.call('initialize', {cwd:dir,provider,model,reasoningEffort:effort,maxTokens:outputLimit}));
    guard(init?.serverInfo?.name === 'deepseek-harness-sdk-runtime','未识别的 DSH SDK');
    await race(messages.get('ready').promise);
  }
  return { initialize, balance, race, send, peer, prepared:messages.get('prepared').promise };
}

export async function deepseek({ base, signal, prompt, authorize, route, provider: source, dual }) {
  guard(dual === true && route === provider && source === provider && typeof authorize === 'function' &&
    typeof prompt === 'string' && prompt.trim() && Buffer.byteLength(prompt) <= 6144,
    '仅允许明确授权的 DeepSeek 单轮纯文本请求');
  const settings = policy(path.dirname(base));
  guard(base === path.join(path.dirname(settings.dir), 'sessions'), '执行目录与本机队列不符');
  const ledger = budget(settings);
  let peer;
  try {
    const { reason, expires } = ledger.status();
    guard(!reason, reason);
    const sdk = open(base, signal, prompt, settings, expires);
    peer = sdk.peer;
    const {race} = sdk;
    const sessionId = randomUUID(), session = createHash('sha256').update(sessionId).digest('hex').slice(0,16);
    await sdk.initialize();
    const balanceMicros = await sdk.balance(), checked = Date.now();
    guard(balanceMicros > settings.floorMicros, 'DeepSeek 余额已到保留线');
    const done = Promise.withResolvers();
    let completed = false, issued = false, answer, usage;
    peer.on((method,p) => {
      if (p?.sessionId !== sessionId) return;
      const event = method === 'session.event' ? p.event : null;
      if (event?.type === 'assistant/message') {
        const {message,usage:u} = event.data;
        guard(issued && !usage && message?.source?.provider === provider && message.source.model === model &&
          Array.isArray(message.content) && message.content.every(b => ['text','reasoning'].includes(b.type)),
          'DeepSeek 回执来源不符');
        answer = message.content.filter(b=>b.type==='text').map(b=>b.text).join('').trim();
        const input = u?.totalTokens - u?.outputTokens, cached = u?.cacheReadTokens ?? 0;
        guard([u?.totalTokens,u?.inputTokens,u?.outputTokens,cached,u?.cacheWriteTokens ?? 0].every(n=>Number.isSafeInteger(n) && n>=0) &&
          input === u.inputTokens + cached + (u.cacheWriteTokens ?? 0), 'DeepSeek 用量无法核实');
        usage = {input, cached, output:u.outputTokens, total:u.totalTokens};
      }
      if (event?.type === 'turn/end') {
        const error = event.data.reason?.error;
        const code = /^[A-Z_]{2,40}$/.test(error?.code) ? error.code : 'UNKNOWN';
        const status = Number.isSafeInteger(error?.status) ? String(error.status) : '';
        guard(['completed','max-tokens'].includes(event.data.reason?.kind),
          'DeepSeek 会话未正常完成（' + code + ' ' + status + '）');
        if (event.data.reason.kind === 'max-tokens') answer = '';
        completed = true;
      }
      if (method === 'session.status' && p.status === 'idle' && completed && usage) done.resolve();
    });
    const ack = await race(peer.call('session/prompt',{sessionId,contentBlocks:[{type:'text',text:prompt}]}));
    guard(ack?.messageId,'DSH 未接收本轮请求');
    const {bytes} = await race(sdk.prepared);
    signal.throwIfAborted();
    guard(policy(path.dirname(base)).binding === settings.binding, 'DeepSeek 配置发生变化');
    const {id,quota,until} = ledger.reserve({balanceMicros,bytes,checked});
    const permit = await authorize({model,effort,session,quota});
    guard(policy(path.dirname(base)).binding === settings.binding, 'DeepSeek 配置发生变化');
    guard(permit === true && Date.now() >= checked && Date.now() < until,'余额许可已失效');
    signal.throwIfAborted();
    issued = true;
    sdk.send({type:'permit',until});
    await race(done.promise);
    const afterMicros = await sdk.balance();
    const billing = ledger.complete(id,afterMicros,usage);
    if (Buffer.byteLength(answer)>12000) answer = '';
    return {provider, model, effort, session, dshSession:sessionId.slice(0,8), answer, usage, billing, quota};
  } finally { peer?.stop(); ledger.close(); }
}
