/**
 * 零依赖插件自测：不装进 dsh，用假 ctx 加载 dsh/index.js。
 *
 * 断言三件事：
 * 1. name / inject 形态对（bundle 入口能被 dsh 当 Host 插件解析）；
 * 2. apply() 注册出 kit_dream 与 kit_verify 两个工具；
 * 3. 两个工具在夹具上真能跑通（exit=0）、输出带 [kit] 前缀。
 * 夹具不存在时只验前两项并打 SKIP 结论，退出码仍 0（开源副本里通常没有夹具）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply, name, inject } from '../dsh/index.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const KIT = path.resolve(HERE, '..')
const FIX = process.env.KIT_FIXTURE || path.resolve(KIT, '../../.probe/kit-smoke/e2e')
const CFG = path.join(FIX, 'kit.config.json')

const problems = []
function check(ok, what) {
  if (ok) console.log('[kit] PASS  ' + what);
  else { problems.push(what); console.log('[kit] FAIL  ' + what); }
}

const pkgName = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).name;
check(name === String(pkgName).split('/').pop(), '插件名与 package.json 一致（' + name + ' ← ' + pkgName + '）');
check(Array.isArray(inject) && inject.indexOf('tools') >= 0, 'inject 声明了 tools');

const regs = [];
const ctx = {
  tools: { register: function (t) { regs.push(t); return function () { const i = regs.indexOf(t); if (i >= 0) regs.splice(i, 1); }; } },
  effect: function (fn) { return fn(); }
};
apply(ctx, {});

const names = regs.map(function (t) { return t && t.name });
check(regs.length === 2, '注册了 2 个工具（实际 ' + regs.length + '）');
check(names.indexOf('kit_dream') >= 0 && names.indexOf('kit_verify') >= 0, '工具名是 kit_dream / kit_verify（' + names.join(', ') + '）');
for (const t of regs) {
  check(!!t.description && typeof t.description === 'string', t.name + ' 有 description（模型靠它决定何时用）');
  check(!!t.parameters && t.parameters.type === 'object', t.name + ' 有 JSON Schema parameters');
  check(typeof t.execute === 'function', t.name + ' 有 execute');
}

let outDream = '';
let outVerify = '';
if (!fs.existsSync(CFG)) {
  console.log('[kit] SKIP  夹具调用（没找到 ' + CFG + '）');
} else {
  const dream = regs.find(function (t) { return t.name === 'kit_dream' });
  const verify = regs.find(function (t) { return t.name === 'kit_verify' });
  outDream = await dream.execute({ mode: 'daily', config: CFG }, {});
  outVerify = await verify.execute({ probes: 'all', config: CFG }, {});
  check(outDream.indexOf('[kit] dream daily exit=0') >= 0, 'kit_dream 在夹具上 exit=0');
  check(outDream.indexOf('[kit] 结论') >= 0, 'kit_dream 输出带 [kit] 结论行');
  check(outVerify.indexOf('[kit] verify exit=0') >= 0, 'kit_verify 在夹具上 exit=0');
  check(outVerify.indexOf('[kit] verify ok') >= 0, 'kit_verify 输出带 [kit] verify ok');
}

if (problems.length) {
  console.log('[kit] 结论：plugin 自测不通过（' + problems.length + ' 项），先别装/别发');
  process.exit(1);
}
if (!outDream) console.log('[kit] 结论：plugin 自测通过（形态与注册 2 项，夹具调用 SKIP）');
else console.log('[kit] 结论：plugin 自测通过（2 个工具注册成功，夹具上 dream/verify 均 exit=0）');