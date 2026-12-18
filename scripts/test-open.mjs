import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tempRoot } from './fixtures.mjs';
import { apply } from '../dsh/index.js';
import { openQueue } from '../panel/lib/dispatch.mjs';
import { browserCommand, panelCommand } from '../panel/open.mjs';

const tmp = tempRoot();
const data = path.join(tmp, 'offline');
Object.assign(process.env, { PANEL_PORT:'0', DSH_OPS_DATA:data, DSH_OPS_SUBSCRIPTION:'1', DSH_OPS_DUAL:'1' });
const tools = [], commands = [], stops = [];
apply({
  tools:{register(t) { tools.push(t); }},
  effect:fn => fn(),
  inject(services, callback) {
    assert.deepEqual(services,['commands']);
    callback({ commands:{register(def){commands.push(def)}}, effect:fn => stops.push(fn()) });
  }
});
assert.equal(tools.length, 3);
assert.equal(commands.length, 1);
assert.equal(commands[0].name, 'ops');
assert.equal(commands[0].recordInput, false);
assert.equal((await commands[0].handler({rawInput:' https://example.invalid'})).kind,'error');
assert.equal((await commands[0].handler({attachments:[{}]})).kind,'error');
assert.equal((await commands[0].handler({signal:AbortSignal.abort()})).kind,'error');
assert(!fs.existsSync(data));
await stops[0]();

const attempts = [];
const local = panelCommand(async p => { attempts.push(p); return false; });
const invoke = (rawInput = '') => local.command.handler({rawInput});
for (const platform of ['win32','darwin','linux']) {
  assert.equal(browserCommand(8799, platform)[1].at(-1),'http://127.0.0.1:8799/');
  for (const arg of [0, -1, '80', '10&whoami', 65536]) assert.throws(() => browserCommand(arg, platform));
}
const script = path.resolve(import.meta.dirname, 'panel.mjs');
assert.equal(spawnSync(process.execPath, [script,'--open','--plan']).status, 2);
assert.match(spawnSync(process.execPath, [script,'--help'],{encoding:'utf8'}).stdout,/--open/);
assert(!fs.existsSync(data));
fs.mkdirSync(data);
const file = path.join(data, 'queue.sqlite');
const q = openQueue(file, {realExecutor:async () => assert.fail(),allowDual:true});
const order = q.command({action:'create', key:randomUUID(), text:'核对订单编号',executor:'dual',
  autonomous:true,confirmRecharge:true,confirm:true,budget:6});
const before = q.snapshot({id:order.id}).job;
q.close();
assert.equal(before.state, 'queued');
try {
  const replies = await Promise.all([invoke(),invoke()]);
  assert.equal(attempts.length,2);
  assert.equal(attempts[0],attempts[1]);
  const url = 'http://127.0.0.1:' + attempts[0] + '/';
  assert.ok(replies.every(r => r.kind==='success' && r.text.includes(url)));
  const home = await fetch(url);
  assert.equal(home.status,200);
  assert.match(await home.text(),/模型与额度/);
  const setup = await fetch(url+'setup');
  assert.equal(setup.status,200);
  assert.match(setup.headers.get('content-type'),/^text\/plain/);
  assert.match(await setup.text(),/1\.50/);
  const get = async () => (await fetch(url+'api/dispatch?id='+before.id)).json();
  const snapshot = await get();
  assert.equal(snapshot.mode,'simulation');
  assert(!snapshot.trial && !snapshot.executors.dual);
  const forbidden = await fetch(url+'api/dispatch',{method:'POST',headers:{Origin:url.slice(0,-1),
    'X-Panel':'dispatch','Content-Type':'application/json'},body: JSON.stringify({action:'create',
      key:randomUUID(),executor:'dual',autonomous:true,text:'合成任务',confirmRecharge:true,confirm:true})});
  assert.equal(forbidden.status,400);
  const blocked = panelCommand(async () => {assert.fail()});
  process.env.PANEL_PORT = String(attempts[0]);
  assert.match((await blocked.command.handler({})).text,/占用/);
  await blocked.dispose();
  await new Promise(r=>setTimeout(r,1130));
  const after = (await get()).job;
  assert.equal(after.turn,before.turn);
  assert.equal(after.state,before.state);
  assert.equal(after.used,0);
  assert.equal((await invoke(' stop')).kind,'success');
  await assert.rejects(fetch(url,{signal:AbortSignal.timeout(1500)}));
} finally { await local.dispose(); }
assert.equal((await invoke()).kind,'error');
console.log('RESULT /ops, stop, re-entry, CLI, hostile input, no paid fallback, queue preservation OK');
