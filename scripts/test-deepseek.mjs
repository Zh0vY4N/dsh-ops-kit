// 合成 SDK 走受限子进程、真实 IPC 和临时账本。所有 fetch 在加载网关前切换到内存替身。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import childProcess from 'node:child_process';
import { mock } from 'node:test';
import { tempRoot } from './fixtures.mjs';
import { budget, configure, policy, quote } from '../panel/lib/deepseek-budget.mjs';
import { deepseek, trialStatus } from '../panel/lib/deepseek.mjs';
import { dispatcher } from '../panel/lib/dispatch-http.mjs';

const root = fs.realpathSync(tempRoot());
const folder = name => {
  const target = path.join(root,name);
  fs.mkdirSync(target);
  return target;
};
const data = folder('panel');
const pkg = folder('sdk');
const bin = path.join(root, process.platform === 'win32' ? 'codex.exe' : 'codex');
fs.writeFileSync(bin, '');
const init = ['--init','--confirm-flash-2-8'];
const review = ['--review-prices',init[1]];
const env = {
  DSH_OPS_SUBSCRIPTION:'1', DSH_OPS_DUAL:'1', DSH_OPS_DSH_HOME:folder('test-profile'),
  DSH_OPS_DATA:data, DSH_OPS_DEEPSEEK_BUDGET_CNY:'0.24', DSH_OPS_DEEPSEEK_FLOOR_CNY:'2.47',
  DSH_OPS_CODEX_HOME:folder('test-codex'), DSH_OPS_CODEX_BIN:bin, DSH_OPS_DSH_DIR:pkg
};
for (const key of ['SystemRoot','WINDIR','COMSPEC','ProgramFiles','ProgramFiles(x86)','ProgramData']) {
  if (process.env[key]) env[key] = process.env[key];
}
process.env = { ...env, SYNTHETIC_CANARY:'omit' };
fs.writeFileSync(path.join(env.DSH_OPS_DSH_HOME,'.credentials.yaml'), '# offline', {mode:0o600});
for (const suffix of ['', '-sdk-minimal','-sdk-jsonrpc-server','-credentials-local','-authorization',
  '-deepseek-account-platform','-llm-deepseek-account','-llm-deepseek']) {
  const name = '@deepseek-ai/dsh'+suffix;
  const dir = suffix ? path.join(pkg,'node_modules',name) : pkg;
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'package.json'), JSON.stringify({name,version:'0.2.0-rc.2'}));
}
const entry = path.join(pkg,'lib','bin.js');
fs.mkdirSync(path.dirname(entry));
fs.writeFileSync(entry,'');
assert.throws(() => configure(['--init']), /核对/);
for (const key of ['DSH_OPS_SUBSCRIPTION','DSH_OPS_DUAL','DSH_OPS_DATA','DSH_OPS_DSH_HOME',
  'DSH_OPS_DEEPSEEK_FLOOR_CNY','DSH_OPS_DEEPSEEK_BUDGET_CNY']) {
  delete process.env[key];
  assert.throws(() => policy());
  process.env[key] = env[key];
}
for (const invalid of ['0','1.49','0.01','-1','0.0001','3e1','nan',' 1','01']) {
  process.env.DSH_OPS_DEEPSEEK_FLOOR_CNY = invalid;
  assert.throws(() => policy());
}
process.env.DSH_OPS_DEEPSEEK_FLOOR_CNY = '1.50';
assert.equal(policy().floorMicros, 1500000);
process.env.DSH_OPS_DEEPSEEK_FLOOR_CNY = env.DSH_OPS_DEEPSEEK_FLOOR_CNY;
assert.throws(() => quote(8193));
assert.ok(trialStatus(data).reason);
configure(init);
assert.throws(() => configure(init));
assert.equal(trialStatus(data).reason,'');
process.env.DSH_OPS_DEEPSEEK_BUDGET_CNY = '9';
assert.throws(() => configure(review), /不符/);
assert.ok(trialStatus(data).reason);
process.env.DSH_OPS_DEEPSEEK_BUDGET_CNY = env.DSH_OPS_DEEPSEEK_BUDGET_CNY;
const settings = policy(data);
const first = budget(settings), second = budget(settings);
const request = { bytes:1024, balanceMicros:5_000_000, checked:Date.now() };
assert.throws(() => first.reserve({...request,checked:Date.now()-16000}), /过期/);
assert.throws(() => first.reserve({...request,balanceMicros:settings.floorMicros+quote(request.bytes)+9999}), /余额/);
const reservation = first.reserve(request);
assert.throws(() => second.reserve(request), /冻结/);
first.close();
assert.throws(() => second.reserve(request), /冻结/);
assert.throws(() => second.complete(reservation.id,2_000_000,{input:100,output:20}), /异常/);
assert.throws(() => second.complete(reservation.id,4_999_000,{input:100,output:5000}), /用量/);
assert.throws(() => second.reserve(request), /冻结/);
second.complete(reservation.id,4_999_000,{input:100,output:20});
assert.throws(() => second.complete(reservation.id,4_999_000,{input:100,output:20}));
second.close();
const original = Date.now();
mock.method(Date, 'now', () => original + 8 * 86400_000);
assert.match(trialStatus(data).reason, /价格/);
mock.restoreAll();
configure(review);
assert.equal(trialStatus(data).reservedMicros, quote(1024));
// 在第二个合成环境中模拟额度用尽与账本丢失，不改动前面环境的账本。
const other = folder('capped');
process.env.DSH_OPS_DATA = other;
process.env.DSH_OPS_DEEPSEEK_BUDGET_CNY = '0.03';
configure(init);
const capped = policy(other);
const wallet = budget(capped);
const one = wallet.reserve({ ...request, checked:Date.now() });
wallet.complete(one.id,4_999_000,{input:100,output:20});
assert.equal(wallet.status().exhausted,true);
assert.throws(() => wallet.reserve({ ...request, checked:Date.now() }), /不足/);
wallet.close();
assert.equal(trialStatus(other).exhausted,true);
const archive = path.join(capped.dir,'prepaid.sqlite');
fs.renameSync(archive, archive + '.offline');
assert.throws(() => budget(capped));
assert.throws(() => configure(init));
assert.equal(fs.existsSync(archive),false);
process.env.DSH_OPS_DATA = data;
process.env.DSH_OPS_DEEPSEEK_BUDGET_CNY = env.DSH_OPS_DEEPSEEK_BUDGET_CNY;
console.log('[kit] PASS  显式开通、核价、并发预留、跨重启冻结和固定总预算');

const server = new EventEmitter();
const handle = await dispatcher(server,data,true);
const call = async body => {
  const req = body ? Object.assign([Buffer.from(JSON.stringify(body))], {
    method:'POST', headers:{'content-type':'application/json','x-panel':'dispatch'}
  }) : {method:'GET'};
  return handle(req, new URL('http://localhost/api/dispatch'), (code,bytes) => ({code,...JSON.parse(bytes)}));
};
const snapshot = await call();
assert.equal(snapshot.mode,'subscription-first');
assert.ok(snapshot.executors.dual);
assert.equal(snapshot.trial.floorMicros,2470000);
assert.equal(snapshot.trial.capMicros,240000);
assert.equal(snapshot.trial.reason,'');
const action = {key:randomUUID(),action:'create',text:'测试',executor:'dual'};
assert.equal((await call(action)).code,400);
assert.equal((await call({...action,confirmRecharge:true})).code,200);
delete process.env.DSH_OPS_DUAL;
assert.equal((await call()).executors.dual,undefined);
assert.equal((await call({...action,key:randomUUID(),confirmRecharge:true})).code,400);
process.env.DSH_OPS_DUAL = '1';
server.emit('close');
console.log('[kit] PASS  本地控制器显示预算并要求逐次确认');

const fakeNetwork = path.join(pkg,'network.mjs');
fs.writeFileSync(fakeNetwork, `
  globalThis.fetch = async (url,init) => {
    if (!['GET','POST'].includes(init.method)) throw Error();
    if (init.method === 'POST') globalThis.sent = true;
    return {ok:true};
  };
`);
fs.writeFileSync(entry, `
  import { createInterface } from 'node:readline';
  import { apply } from 'GATE';
  const kind = process.env.TEST_KIND;
  const write = value => process.stdout.write(JSON.stringify(value)+'\\n');
  if (process.permission.has('child') || process.permission.has('worker') ||
      process.permission.has('fs.read',process.env.TEST_LEDGER) ||
      process.permission.has('fs.write',process.env.TEST_LEDGER) || process.env.SYNTHETIC_CANARY ||
      process.env.DSH_OPS_DSH_HOME || process.env.DSH_OPS_SUBSCRIPTION) process.exit(2);
  apply({deepseekAccount:{ async getBalance() {
    await fetch('https://platform.deepseek.com/api/v0/users/get_user_summary',{method:'GET',redirect:'error'});
    return {status:'ready',value:[{currency:kind==='currency'?'USD':'CNY',
      balance:kind==='low'?'2.471':globalThis.sent?'4.765431':'4.76543219'}]};
  }}});
  for await (const line of createInterface({input:process.stdin})) {
    const {method,id,params} = JSON.parse(line);
    if (method === 'initialize') {
      if (params.provider !== 'deepseek-account' || params.maxTokens !== 1536) process.exit(3);
      write({id,result:{serverInfo:{name:'deepseek-harness-sdk-runtime'}}});
      continue;
    }
    const {sessionId,contentBlocks} = params;
    write({id,result:{messageId:'test'}});
    const body = {system:process.env.DSH_SYSTEM_PROMPT,model:'deepseek-flash',stream:true,
      max_tokens:1536,thinking:{type:'enabled'},output_config:{effort:'high'},tools:[],
      messages:[{role:'user',content:contentBlocks}]};
    if (kind==='tools') body.tools.push({});
    if (kind==='extra') body.extra='other';
    if (kind==='context') body.messages.push(body.messages[0]);
    if (kind==='model') body.model='other';
    if (kind==='limit') body.max_tokens++;
    if (kind==='text') body.messages[0].content[0].text='different';
    const endpoint = kind==='host'?'https://example.invalid':'https://api.deepseek.com/anthropic/v1/messages';
    try {
      await fetch(endpoint,{method:'POST',body:JSON.stringify(body),redirect:kind==='redirect'?'follow':'error'});
    } catch { continue; }
    const emit = (type,data) => write({method:'session.event',params:{sessionId,event:{type,data}}});
    emit('assistant/message',{message:{source:{provider:'deepseek-account',model:body.model},
      content:[{type:'reasoning',text:'omit'},{type:'text',text:'ok'}]},
      usage:{inputTokens:80,outputTokens:20,cacheReadTokens:5,totalTokens:105}});
    emit('turn/end',{reason:{kind:'completed'}});
    write({method:'session.status',params:{sessionId,status:'idle'}});
  }
`.replace('GATE',new URL('../panel/lib/deepseek-gate.mjs',import.meta.url).href));
let scenario = 'normal', posts = 0;
const spawn = childProcess.spawn;
mock.method(childProcess,'spawn',(exe,args,opts) => {
  assert.equal(exe, process.execPath);
  assert.ok(args.includes(entry));
  assert.equal(opts.env.HOME,opts.cwd);
  assert.equal(opts.env.DSH_HOME,path.join(opts.cwd,'home'));
  const patch = fs.readFileSync(path.join(opts.cwd,'session.yml'),'utf8');
  for (const id of ['llm-deepseek','llm-retry','pty','terminal-pwsh','persistent-pwsh','subprocess','sessions']) {
    assert.ok(patch.includes('id: '+id+'\n  disabled: true'));
  }
  const child = spawn(exe,['--import',pathToFileURL(fakeNetwork).href,...args],
    {...opts,env:{...opts.env,TEST_KIND:scenario,TEST_LEDGER:path.join(settings.dir,'prepaid.sqlite')}});
  child.prependListener('message',msg => { if (msg.type==='balance' && msg.micros===4765431) posts++; });
  return child;
});
syncBuiltinESMExports();
const run = (authorize = () => true) => deepseek({
  base:path.join(data,'sessions'), signal:AbortSignal.timeout(10000), dual:true,
  route:'deepseek-account', provider:'deepseek-account', prompt:'synthetic', authorize
});
try {
  for (scenario of ['currency','low','tools','context','host','model','text','limit','extra','redirect']) {
    await assert.rejects(run(), /受阻/);
  }
  assert.equal(posts,0);
  assert.equal(trialStatus(data).reservedMicros,quote(1024));
  scenario = 'normal';
  const answer = await run();
  assert.equal(answer.provider,'deepseek-account');
  assert.equal(answer.answer,'ok');
  assert.equal(answer.quota.balanceMicros,4765432);
  assert.equal(answer.billing.upperMicros,330);
  assert.equal(posts,1);
  await assert.rejects(run(() => undefined), /许可/);
  assert.equal(posts,1);
  assert.match(trialStatus(data).reason,/冻结/);
  configure(review);
  await assert.rejects(run(),/冻结/);
  assert.equal(posts,1);
} finally { mock.restoreAll(); syncBuiltinESMExports(); }
console.log('[kit] PASS  受限 SDK 管道与单次授权、模型和请求校验、失败不重发');
