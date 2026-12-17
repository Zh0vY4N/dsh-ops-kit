// 两个独立进程共用一份临时 SQLite 队列。即便主机已启用订阅，这个实验也没有真实执行器。
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { openQueue } from '../panel/lib/dispatch.mjs';

const tasks = Array.from({ length: 100 }, (_, i) => '检查第 ' + String(i + 1).padStart(3, '0') + ' 组样本');
function until(db, id, test) {
  for (let i = 0; i < 400; i++) {
    const j = db.snapshot({ id }).job;
    if (test(j)) return j;
    db.tick();
  }
  throw new Error('进度不符合预期');
}
const create = (db, text, budget) => db.command({ action: 'create', key: randomUUID(),
  text, budget, limit: 2048, retries: 0, scope: '只核对合成样本', acceptance: '每组均有回执' }).id;

export function firstRun(file) {
  const db = openQueue(file);
  try {
    const id = create(db, tasks.join('\n'), 100);
    const j = until(db, id, s => s.verified === 87);
    assert.equal(j.used, 87);
    assert.equal(j.phase, 'queued');
    console.log('[1/3] 完成 87 / 100 步，退出第一个进程');
  } finally { db.close(); }
}

export function resumeRun(file, capture = () => {}) {
  const db = openQueue(file);
  try {
    const { job: saved } = db.snapshot();
    const { id } = saved;
    assert.equal(saved.verified, 87);
    const refs = j => j.steps.slice(0, 87).map(s => s.artifact);
    assert.ok(refs(saved).every(Boolean));
    capture('saved', db.snapshot());
    db.tick();
    assert.equal(db.snapshot().job.steps[db.snapshot().job.index].goal, tasks[87]);
    capture('resume', db.snapshot());
    const j = until(db, id, s => s.state === 'done');
    assert.deepEqual(refs(j), refs(saved));
    assert.equal(j.verified, 100);
    assert.equal(j.used, 100);
    assert.equal(j.context.realCalls, 0);
    const inputs = j.steps.map(s => {
      assert.equal(s.attempts, 1);
      const data = db.evidence(id, s.artifact).data;
      assert.equal(data.request.goal, s.goal);
      assert.ok(data.input > 0 && data.input <= 2048);
      return data.input;
    });
    assert.equal(Math.max(...inputs), j.context.peak);
    capture('done', db.snapshot(), inputs);
    console.log('[2/3] 从第 88 步续跑到 100 / 100，重复派发 0 次，单轮输入峰值 ' + j.context.peak + ' B / 2048 B');
    const small = create(db, '整理清单\n标注重复项\n核对缺失项\n汇总报告', 3);
    const blocked = until(db, small, s => s.state === 'blocked');
    for (let n = 0; n < 12; n++) db.tick();
    assert.equal(blocked.verified, 3);
    assert.equal(db.snapshot({ id: small }).job.steps[3].attempts, 0);
    assert.equal(db.snapshot().costs.modelCalls, 0);
    capture('blocked', db.snapshot({ id: small }));
    console.log('[3/3] 四步任务只给 3 次额度，第 4 步未发出。全程本地模拟，模型调用 0 次。');
  } finally { db.close(); }
}

if (import.meta.main) {
  const dir = mkdtempSync(join(tmpdir(), 'ops-demo-'));
  try {
    const file = join(dir, 'demo.sqlite');
    const child = spawnSync(process.execPath, ['--input-type=module', '-e',
      'import { firstRun } from ' + JSON.stringify(import.meta.url) + '; firstRun(process.argv[1])', file],
    { stdio: 'inherit', timeout: 30000 });
    if (child.error) throw child.error;
    assert.equal(child.status, 0);
    resumeRun(file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
