import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate as flush } from 'node:timers/promises';
import { openQueue } from '../panel/lib/dispatch.mjs';
import { models } from '../panel/lib/codex.mjs';
import { DatabaseSync } from 'node:sqlite';
import { tempRoot } from './fixtures.mjs';
import { join } from 'node:path';


const flash = 'deepseek-account', topic = '购物车', rule = '满 100 元减 20 元';
const goal = '算出 100 元的实付金额。项目规则：' + rule + '。';
const input = { action:'create', executor:'dual', autonomous:true, text:goal, memoryKey:topic,
  confirmRecharge:true, budget:6, retries:1 };
const file = join(tempRoot(), 'queue.sqlite');
const calls = [];
let fault, reviewCount;
const open = () => openQueue(file, { allowDual:true, realExecutor:async args => {
  const { route, prompt, authorize, oneFlash } = args;
  const deep = route === flash;
  const req = JSON.parse(prompt.split('\n').at(-1)), t = req.team;
  const session = randomUUID(), [model, effort] = deep ? ['deepseek-flash','high'] : models[route];
  calls.push({ session, route, req, oneFlash });
  authorize({ model, effort, session, quota:{ checked:Date.now(), week:5, provider:args.provider } });
  const v = { receipt:req.receipt, status:'done', result:'80' };
  if (t.role === 'plan') {
    v.result = '先列公式再核算';
    v.criteria = '刚好达到门槛应减免';
    v.tasks = [{ worker:'luna', goal:'列公式', why:'推导' }, { worker:'flash', goal:'核算金额', why:'计算' }];
    if (fault === 'standard') v.tasks.reverse();
    if (fault === 'duplicateFlash') v.tasks[0].worker = 'flash';
    if (fault === 'unknown') v.tasks[0].worker = 'astra';
    if (fault === 'inject') v.tasks[0].provider = 'custom';
    if (fault === 'tooMany') v.tasks.push({ worker:'luna', goal:'重复执行', why:'再算' });
  } else if (t.review) {
    v.approved = !(fault === 'repair' && !reviewCount++);
    if (!v.approved) v.result = '检查是否包含等号';
    v.checks = '已核算';
    v.lesson = t.handoff.lesson;
  } else if (t.extract) v.lesson = t.candidate;
  if (deep && fault === 'broken') v.receipt = 'wrong';
  return { session, model, effort, provider:args.provider, dshSession:deep ? 'local' : null,
    usage:{ input:120, cached:0, output:40, total:160 }, answer:JSON.stringify(v) };
}});
let q=open();
const create = (opts={}) => q.command({ ...input, key:randomUUID(), ...opts }).id;
async function run(which, opts={}) {
  fault=which;
  reviewCount=0;
  calls.length=0;
  const key=randomUUID(), id=create({...opts,key});
  assert.equal(create({...opts,key}),id);
  for (let n=0;n<80;n++) {
    q.tick(); await flush();
    const j=q.snapshot({id}).job;
    if (j.terminal || j.hold) return j;
    if (j.phase === 'checking') {
      q.close(); q=open();
      assert.equal(q.snapshot({id}).job.phase,'checking');
    }
  }
  throw Error('任务未结束');
}
try {
  for (const opts of [{budget:3},{executor:'team'},{autonomous:'yes'},{confirmRecharge:false}]) assert.throws(()=>create(opts));
  assert.throws(()=>create({confirmOneFlash:true}));
  const first=await run('normal');
  assert.equal(first.phase,'done');
  assert.equal(first.team.saved.lesson,rule);
  assert.deepEqual(calls.map(c=>c.route),['astra','auto',flash,'astra']);
  assert(!calls.some(c=>c.oneFlash));
  assert(calls.every(c=>c.req.team.objective===goal));
  assert.equal(calls.at(-1).req.team.handoff.earlier.length,1);
  const standard=await run('standard');
  assert.equal(standard.phase, 'done');
  assert.deepEqual(calls.map(c=>c.route),['astra',flash,'auto','astra']);
  assert.equal(new Set(calls.map(c=>c.session)).size,4);
  assert.equal(calls[2].req.team.handoff.result, '80');
  const second=await run('repair');
  assert.deepEqual(calls.map(c=>c.route),['astra','auto',flash,'astra','auto','astra']);
  assert.equal(second.phase,'done');
  assert(calls.every(c=>c.req.team.reference[0]===rule));
  assert.match(calls[4].req.lastFailure.problem,/等号/);
  for(const bad of ['unknown','inject','tooMany','duplicateFlash']) {
    const j=await run(bad,{budget:4,retries:0});
    assert.equal(j.phase,'failed');
    assert.deepEqual(calls.map(c=>c.route),['astra']);
  }
  assert.equal((await run('broken')).phase,'failed');
  assert.equal(calls.filter(c=>c.route===flash).length,1);
  assert.equal((await run('normal',{limit:512})).hold,'blocked');
  assert.equal(calls.length,0);
  const db=new DatabaseSync(file,{readOnly:true});
  assert.equal(db.prepare('SELECT count(*) n FROM team_memory').get().n,1);
  db.close();
  console.log('RESULT autonomous restart, reverse routing, repair, limits, permissions, memory OK');
} finally { q.close(); }
