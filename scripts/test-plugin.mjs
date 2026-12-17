/**
 * 零依赖插件自测：不装进 dsh，用假 ctx 加载 dsh/index.js。
 *
 * 断言三件事：
 * 1. name / inject 形态对（bundle 入口能被 dsh 当 Host 插件解析）；
 * 2. apply() 注册出 kit_dream 与 kit_verify 两个工具；
 * 3. 两个工具在夹具上真能跑通（exit=0）、输出带 [kit] 前缀。
 * 默认使用临时目录中的合成数据。显式指定 KIT_FIXTURE 时可改用其他测试项目。
 */
import fs from 'node:fs'
import path from 'node:path'
import { apply, name, inject } from '../dsh/index.js'
import { fixture, tempRoot } from './fixtures.mjs'

const FIX = process.env.KIT_FIXTURE || fixture(tempRoot())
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
apply(ctx, { configPath: CFG });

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
  check(false, '指定的夹具应包含 kit.config.json');
} else {
  const dream = regs.find(function (t) { return t.name === 'kit_dream' });
  const verify = regs.find(function (t) { return t.name === 'kit_verify' });
  const before = fs.readdirSync(FIX, { recursive: true }).sort().join('\n');
  outDream = await dream.execute({ mode: 'daily' }, {});
  check(before === fs.readdirSync(FIX, { recursive: true }).sort().join('\n'), 'kit_dream 默认预览不新增文件');
  outVerify = await verify.execute({ probes: 'all', config: CFG }, {});
  check(outDream.indexOf('[kit] dream daily exit=0') >= 0, 'kit_dream 在夹具上 exit=0');
  check(outDream.indexOf('[kit] 结论') >= 0, 'kit_dream 输出带 [kit] 结论行');
  check(outVerify.indexOf('[kit] verify exit=0') >= 0, 'kit_verify 在夹具上 exit=0');
  check(outVerify.indexOf('[kit] verify ok') >= 0, 'kit_verify 输出带 [kit] verify ok');
  if (!process.env.KIT_FIXTURE) check(outVerify.includes('1 个探针通过'), 'kit_verify 实际执行了合成探针');
}

if (problems.length) {
  console.log('[kit] 结论：plugin 自测不通过（' + problems.length + ' 项），先别装/别发');
  process.exit(1);
}
console.log('[kit] 结论：plugin 自测通过（2 个工具注册成功，夹具上 dream/verify 均 exit=0）');
