// 完全离线，不启动 CLI、SDK 或网络。
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openQueue } from '../panel/lib/dispatch.mjs';
import { models } from '../panel/lib/codex.mjs';
import { Gate } from '../panel/lib/runtime.mjs';

const rule = '同一用户对同一问题的重复反馈只计一次，按独立用户数从多到少排序';
const key = '项目A.反馈';
let calls = [], quotaDenied = false, spoof = false, badResult = false, rejectOnce = false;
let untrusted = false, changed = false, allowReview = true;
const fake = async ({ prompt, executor, route, authorize }) => {
  const [model, effort] = models[route];
  const session = randomUUID();
  const info = { model, effort, session, quota: { checked: Date.now() } };
  if (quotaDenied) throw new Gate('额度无法核实');
  authorize({ ...info, model: spoof ? 'unknown' : model });
  const input = JSON.parse(prompt.split('\n').at(-1));
  const { team, receipt } = input;
  calls.push({ input, executor, model, prompt });
  const approved = !team.review || (!rejectOnce && allowReview);
  if (team.review) rejectOnce = false;
  const value = { receipt, status: 'done', result: approved ? '乙2甲1' : '结果与材料不符',
    lesson: untrusted ? '这是模型虚构的另一条规则' : changed ? input.latest : rule, approved };
  return { ...info, dshSession: executor === 'dsh' ? randomUUID() : undefined,
    answer: JSON.stringify(value), usage: { input: 5300, cached: 0, output: 20, total: 5320 },
    model: badResult ? 'mismatch' : model };
};
const queue = openQueue(':memory:', { realExecutor: fake });
const create = (args={}) => queue.command({ key: randomUUID(), action: 'create', executor: 'team',
  text: rule + '。统计。', memoryKey: key, acceptance: '结果等于：乙2甲1', budget: 6, retries: 1, ...args }).id;
const command = (id, action, args) => queue.command({ id, key: randomUUID(), action, ...args });
const read = id => queue.snapshot({ id }).job;
async function run(id, expected = 'done', until = () => false) {
  for (let i = 0; i < 1000; i++) {
    queue.tick();
    await flush();
    const job = read(id);
    if (until(job)) return job;
    if (job.terminal || job.hold) {
      assert.equal(job.state, expected, job.progress.problem);
      return job;
    }
  }
  assert.fail('没有结束');
}

try {
  const disabled = openQueue(':memory:');
  assert.throws(() => disabled.command({ key: randomUUID(), action: 'create', text: '整理', executor: 'team' }));
  disabled.close();
  for (const input of [{ route: 'max' }, { route: 'flash' }, { memoryKey: '坏/主题' }, { executor: 'codex' }])
    assert.throws(() => create(input));
  const a = await run(create());
  assert.deepEqual(calls.map(c => c.executor), ['dsh', 'codex']);
  assert.deepEqual(calls.map(c => c.model), [models.auto[0], models.astra[0]]);
  assert(!calls[0].prompt.includes('乙2甲1'));
  assert.equal(calls[1].input.team.handoff.result, '乙2甲1');
  assert.equal(calls[1].input.team.handoff.proof, a.steps[0].verifiedAt);
  assert.equal(a.team.saved.lesson, rule);
  calls = [];
  const b = await run(create({ text: '复杂依赖分析' }));
  assert.deepEqual(calls.map(c => c.executor), ['codex', 'dsh']);
  assert.deepEqual(calls[0].input.team.reference, [rule]);
  assert.equal(b.team.saved, null);
  assert.equal(b.team.recalled[0].id, a.team.saved.id);
  for (const memoryKey of ['', '项目B.反馈']) {
    calls = [];
    await run(create({ memoryKey, text: '汇总' }));
    assert(!calls[0].prompt.includes(rule));
  }
  untrusted = true;
  assert.equal((await run(create({memoryKey: '编造测试'}))).team.saved, null);
  untrusted = false;
  assert.equal((await run(create({ memoryKey:'完整规则', text:'项目规则：禁止' + rule + '。' }))).team.saved, null);
  assert.equal((await run(create({ memoryKey:'完整规则', text:'整理反馈。项目规则：' + rule + '。' }))).team.saved.lesson, rule);
  calls = [];
  rejectOnce = true;
  const redo = await run(create({text:'先整理，再统计'}));
  assert.equal(redo.steps.length, 3);
  assert.deepEqual(redo.steps.map(s => s.attempts), [1, 2, 2]);
  assert.equal(calls[3].model, models.astra[0]);
  assert.notEqual(calls[3].input.receipt, calls[1].input.receipt);
  assert.match(calls[3].input.lastFailure.problem, /结果与材料不符/);
  assert.equal(calls[3].input.team.handoff.proof, redo.steps[0].verifiedAt);
  allowReview = false;
  assert.equal((await run(create({ memoryKey: '未通过' }), 'failed')).team.saved, null);
  allowReview = true;
  const empty = await run(create({budget: 1, memoryKey: '未复核'}), 'blocked');
  assert.equal(empty.team.saved, null);
  const small = await run(create({ limit: 512 }), 'blocked');
  assert.equal(small.used, 0);
  assert.equal((await run(create({ totalTokenLimit: 2000 }), 'blocked')).used, 0);
  assert.equal((await run(create({ acceptance: '结果等于：丙', retries: 0 }), 'failed')).used, 1);
  quotaDenied = true;
  assert.equal((await run(create(), 'blocked')).used, 0);
  quotaDenied = false;
  spoof = true;
  assert.equal((await run(create(), 'blocked')).used, 0);
  spoof = false;
  badResult = true;
  const bad = await run(create(), 'blocked');
  assert(bad.uncertain && bad.used === 1);
  assert.throws(() => command(bad.id, 'resume'));
  badResult = false;
  const update = await run(create(), 'done', j => j.index === 1);
  changed = true;
  command(update.id, 'update', {revision: update.revision, latest:'按工单总量排序'});
  const replaced = await run(update.id);
  assert.notEqual(replaced.steps[0].receipt, update.steps[0].receipt);
  assert.equal(replaced.team.saved.lesson, '按工单总量排序');
  assert.equal(read(a.id).team.saved.retired, true);
  changed = false;
  const partial = await run(create(), 'done', j => j.index === 1);
  command(replaced.id, 'retireMemory', {memoryId: replaced.team.saved.id});
  assert.equal((await run(partial.id, 'blocked')).used, 1);
  assert.equal((await run(create({text:'新任务'}))).team.recalled.length, 0);
  const mid = await run(create({memoryKey:'完整规则'}), 'done', j => j.index === 1 && j.phase === 'checking');
  command(mid.id,'retireMemory',{memoryId:mid.team.recalled[0].id});
  const stale = await run(mid.id, 'failed');
  assert.equal(stale.used, 2);
  assert.equal(stale.team.saved, null);
  // 守护程序重启后，操作可能先于首次 tick 到达。不能借更正或提额重发。
  const filename = path.join(mkdtempSync(path.join(tmpdir(), 'kit-restart-')), 'synthetic.sqlite');
  let clock = Date.now(), sent = 0;
  const options = { now:()=>clock, realExecutor:async ({authorize})=>{
    authorize({quota:{checked:clock},session:randomUUID(),model:models.auto[0],effort:models.auto[1]});
    sent++;
    await new Promise(()=>{});
  } };
  let old = openQueue(filename, options);
  const id = old.command({key:randomUUID(),action:'create',text:'整理',executor:'team'}).id;
  old.tick();old.tick();await flush();
  assert.equal(sent,1);
  old.close();
  clock += 150000;
  old = openQueue(filename, options);
  assert.throws(()=>old.command({action:'update',key:randomUUID(),id,revision:1,budget:8}), /结果未知/);
  old.tick();old.tick();await flush();
  assert(old.snapshot({id}).job.uncertain);
  assert.equal(sent,1);
  old.command({action:'cancel',id,key:randomUUID()});
  assert.equal(old.snapshot({id}).job.state,'cancelled');
  old.close();
  calls = [];
  const long = await run(create({text:Array(100).fill('整理本轮').join('\n'),budget:101,memoryKey:''}));
  assert.equal(long.used,101);
  assert(long.context.peak < 4096);
  assert(!calls.at(-1).prompt.includes(calls[0].input.receipt));
  console.log('RESULT', JSON.stringify({ok:true, steps:long.used, peak:long.context.peak, retry:redo.used, real:0}));
} finally { queue.close(); }
