/**
 * 零依赖插件自测：不装进 dsh，用假 ctx 加载 dsh/index.js。
 *
 * 断言三件事：
 * 1. name / inject 形态对（bundle 入口能被 dsh 当 Host 插件解析）；
 * 2. apply() 注册出分工预览、日结和检查工具。
 * 3. 本地规划与命令行一致，日结和检查在夹具上能跑通。
 * 默认使用临时目录中的合成数据。显式指定 KIT_FIXTURE 时可改用其他测试项目。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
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
check(regs.length === 3, '注册了 3 个工具（实际 ' + regs.length + '）');
check(['kit_plan','kit_dream','kit_verify'].every(key => names.includes(key)), '工具名 ' + names.join(', '));
for (const t of regs) {
  check(!!t.description && typeof t.description === 'string', t.name + ' 有 description（模型靠它决定何时用）');
  check(!!t.parameters && t.parameters.type === 'object', t.name + ' 有 JSON Schema parameters');
  assert.deepEqual(t.output.schema, {type:'string'});
  assert.deepEqual(t.output.render({},'ok'), [{type:'text',text:'ok'}]);
  check(typeof t.execute === 'function', t.name + ' 有 execute');
}

const planner = regs.find(t => t.name === 'kit_plan');
const cli = fileURLToPath(new URL('./panel.mjs', import.meta.url));
const goal = '给购物车加上优惠券，满 100 元减 20 元，写出实现和边界测试';
const parse = text => JSON.parse(text.replace(/^\[kit\] /, ''));
const data = path.join(FIX, 'no-queue');
const run = (...args) => spawnSync(process.execPath, [cli, '--plan', ...args], {
  encoding: 'utf8', timeout: 10000, env: { ...process.env, DSH_OPS_DATA: data, DSH_OPS_DUAL: '1' }
});
for (const mode of ['dual','team']) {
  const result = parse(await planner.execute({ goal, mode }));
  assert.equal(result.preview, true);
  assert.equal(result.steps.length, 4);
  assert.equal(result.steps.at(-1).role, 'review');
  assert.ok(result.steps.every(s => s.executor && s.model && s.reason));
  assert.equal(result.steps.some(s => s.model === 'deepseek-flash'), mode === 'dual');
  assert.deepEqual(JSON.parse(run(goal, mode).stdout), result);
}
assert.equal(fs.existsSync(data), false);
assert.equal(run(' ', 'dual').status, 2);
assert.equal(run(goal, 'live').status, 2);
await assert.rejects(planner.execute({goal:' '}));
assert.ok(!(await planner.execute({goal:'整理规则 password=' + 'x'.repeat(16)})).includes('x'.repeat(16)));
check(true, '两种协作模式在插件与 CLI 分工一致，未创建队列，拒绝无效模式，隐藏敏感字段');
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
console.log('[kit] 结论：plugin 自测通过（3 个工具注册成功，离线分工与夹具检查均通过）');
