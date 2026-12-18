/**
 * DSH 工具入口。分工预览与面板共用本地算法，日结和检查转发到包内命令。
 *
 * 设计约束（改之前先读）:
 * 1. 这个插件只做转发，不含任何业务逻辑；dream/verify 的规则全在 bin/ 里。
 * 2. 默认 dry-run：只有调用方显式传 apply:true，才会给 dream 加 --apply。
 * 3. 没有 kit.config.json 时两个脚本自己非 0 退出、不写文件；这里只把原话转给模型。
 * 4. 输出一律带 [kit] 前缀（脚本自己打的），模型据此认出这不是目标仓库自带的闸门。
 */
import { panelCommand } from '../panel/open.mjs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-ops-kit'
export const inject = ['tools']

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..')
const DREAM = path.join(PKG, 'bin', 'dream.mjs')
const VERIFY = path.join(PKG, 'bin', 'verify.py')
const MODES = ['daily', 'weekly', 'card', 'after-deploy', 'status']
const DREAM_TIMEOUT = 60000
const VERIFY_TIMEOUT = 180000
const MAX_OUT = 8000

function clip(s) {
  const t = String(s === undefined || s === null ? '' : s)
  if (t.length <= MAX_OUT) return t
  return '…（超长截断，只保留最后 ' + MAX_OUT + ' 字符）' + String.fromCharCode(10) + t.slice(-MAX_OUT)
}

function nodeBin() { return process.env.NODE_BIN || process.execPath }
function pythonBin() { return process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3') }

function run(cmd, argv, signal, timeoutMs) {
  return new Promise(function (resolve) {
    let child
    try {
      child = spawn(cmd, argv, { cwd: PKG, windowsHide: true, env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' }) })
    } catch (e) {
      resolve({ code: -1, out: '', err: String((e && e.message) || e) });
      return;
    }
    let out = '';
    let err = '';
    let settled = false;
    let timer = null;
    function finish(r) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(r);
    }
    function kill() { try { child.kill(); } catch (e) { /* 已经退出 */ } }
    timer = setTimeout(function () {
      kill();
      finish({ code: -1, out: out, err: err + '\n[kit] 超时 ' + timeoutMs + 'ms，已终止' });
    }, timeoutMs);
    if (signal && typeof signal.addEventListener === 'function') {
      if (signal.aborted) {
        kill();
        finish({ code: -1, out: '', err: '[kit] 调用已取消' });
        return;
      }
      signal.addEventListener('abort', function () { kill(); }, { once: true });
    }
    child.stdout.on('data', function (d) { out += String(d) });
    child.stderr.on('data', function (d) { err += String(d) });
    child.on('error', function (e) { finish({ code: -1, out: out, err: err + '\n' + String((e && e.message) || e) }) });
    child.on('close', function (code) { finish({ code: code === null ? -1 : code, out: out, err: err }) });
  });
}

function cfgArg(args, config) {
  const direct = args && typeof args.config === 'string' ? args.config.trim() : ''
  const fallback = config && typeof config.configPath === 'string' ? config.configPath.trim() : ''
  const chosen = direct || fallback
  return chosen ? '--config=' + path.resolve(chosen) : ''
}

function dreamTool(config) {
  return {
    name: 'kit_dream',
    description:
      'Run the ops-kit dream pass (daily / weekly / card / after-deploy / status). ' +
      'Use it when a long session needs its memory consolidated: 日结、周总账、把刚踩的坑写成事实卡、发版后核对登记、看当前状态。' +
      'Default is dry-run; pass apply:true only when the user asked for a write in this turn. ' +
      'Output starts with [kit]: this is never the target repo own release gate — do not treat its green as a deploy approval.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: MODES, description: 'daily 日结（默认）/ weekly 周总账 / card 落一张事实卡 / after-deploy 发版后核对 / status 现状卡' },
        apply: { type: 'boolean', description: 'true 才真正写文件；默认 false（dry-run）' },
        force: { type: 'boolean', description: 'daily 今天已跑过时强制重跑' },
        config: { type: 'string', description: 'kit.config.json 路径；省略则脚本自己按 脚本目录 → 上级 → 上两级 → cwd 查找' },
        symptom: { type: 'string', description: 'mode=card 时：现象' },
        cause: { type: 'string', description: 'mode=card 时：原因' },
        fix: { type: 'string', description: 'mode=card 时：修法' },
        lesson: { type: 'string', description: 'mode=card 时：一句话教训（下次别再踩）' }
      },
      required: ['mode']
    },
    isConcurrencySafe: function () { return false },
    async execute(args, exec) {
      const a = args || {};
      const mode = String(a.mode || 'daily');
      if (MODES.indexOf(mode) < 0) throw new Error('kit_dream: mode 只能是 ' + MODES.join(' | '));
      const argv = [DREAM, '--' + mode];
      if (mode === 'card') {
        const keys = ['symptom', 'cause', 'fix', 'lesson'];
        for (const k of keys) {
          if (typeof a[k] === 'string' && a[k].trim()) argv.push('--' + k + '=' + a[k].trim());
        }
      }
      const c = cfgArg(a, config);
      if (c) argv.push(c);
      if (a.apply === true) argv.push('--apply');
      if (a.force === true) argv.push('--force');
      const r = await run(nodeBin(), argv, exec && exec.signal, DREAM_TIMEOUT);
      const head = '[kit] dream ' + mode + ' exit=' + r.code + (r.code === 0 ? '（正常；退出 0 不代表没有告警，看结论行）' : '（非 0：配置缺失或有告警）');
      return clip(head + String.fromCharCode(10) + r.out + (r.err ? String.fromCharCode(10) + '[stderr]' + String.fromCharCode(10) + r.err : ''));
    }
  };
}

function verifyTool(config) {
  return {
    name: 'kit_verify',
    description:
      'Run the ops-kit static gate: node --check on the configured globs, inline <script> parsing in configured HTML, ' +
      'and registered probes that must print RESULT {"ok":true}. 发版前跑它，或提交前只验改动文件。' +
      'Output starts with [kit] and is prefixed; it is never a substitute for the target repo own gate.',
    parameters: {
      type: 'object',
      properties: {
        probes: { type: 'string', description: '留空不跑探针；"all" 全跑；"a,b" 点名跑；"default" 跑标记为默认的' },
        changed: { type: 'boolean', description: 'true 时只验本次改动（需要 git）' },
        quiet: { type: 'boolean', description: '只打结论行' },
        config: { type: 'string', description: 'kit.config.json 路径；省略则自动查找' }
      },
      required: []
    },
    isConcurrencySafe: function () { return true },
    async execute(args, exec) {
      const a = args || {};
      const argv = [VERIFY];
      const c = cfgArg(a, config);
      if (c) argv.push(c);
      const pr = typeof a.probes === 'string' ? a.probes.trim() : '';
      if (pr === 'default') argv.push('--probes');
      else if (pr) argv.push('--probes=' + pr);
      if (a.changed === true) argv.push('--changed');
      if (a.quiet === true) argv.push('--quiet');
      const r = await run(pythonBin(), argv, exec && exec.signal, VERIFY_TIMEOUT);
      const head = '[kit] verify exit=' + r.code + (r.code === 0 ? '（通过）' : '（未通过：先看上面的明细行）');
      return clip(head + String.fromCharCode(10) + r.out + (r.err ? String.fromCharCode(10) + '[stderr]' + String.fromCharCode(10) + r.err : ''));
    }
  };
}

function planTool() {
  return {
    name: 'kit_plan',
    description: '离线拆解一个目标，列出每一步的执行环境、模型、理由和独立复核人。只预览分工，不发请求、不读项目记忆、不加入队列。目标仅填写合成文本。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['goal'],
      properties: {
        goal: { type: 'string', minLength: 1, maxLength: 2048 },
        mode: { type: 'string', enum: ['dual', 'team'], description: 'dual 预览独立协作，team 预览共用订阅' }
      }
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const { preview } = await import('../scripts/preview.mjs');
      return '[kit] ' + JSON.stringify(preview(args?.goal, args?.mode));
    }
  };
}

export function apply(ctx, config) {
  const cfg = config || {};
  const tools = [planTool(), dreamTool(cfg), verifyTool(cfg)];
  const register = function (tool) {
    tool.output = {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }]
    };
    try {
      ctx.tools.register(tool);
    } catch (e) {
      console.error('[kit] ' + tool.name + ' 注册失败（不影响宿主）：' + String((e && e.message) || e));
    }
  };
  for (const t of tools) register(t);
  // Only interactive hosts expose commands. Keep SDK-only profiles usable.
  function mount(child) {
    const panel = panelCommand();
    child.commands.register(panel.command);
    child.effect(() => () => panel.dispose());
  }
  if (typeof ctx.inject === 'function') ctx.inject(['commands'], mount);
  else if (ctx.commands?.register && typeof ctx.effect === 'function') mount(ctx);
}
