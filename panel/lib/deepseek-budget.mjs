// 一个面板数据目录共用一个账本。金额统一为整数微元，不根据余额差额推断实际支出。
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Gate, guard, localPath, requireSubscription } from './runtime.mjs';

export const outputLimit = 1536;
export const freshness = 15_000;
const duration = 7 * 86400_000;
const price = 'deepseek-flash:2/8';
const unavailable = 'DeepSeek 账本缺失或异常，禁止自动初始化或重置';
const outdated = '请重新核实 DeepSeek Flash 的官方价格';
const conflict = 'DeepSeek 预算、账号目录或数据目录与原账本不符';
const confirmation = '--confirm-flash-2-8';

// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
// 启用前由操作者核对全时段最高单价。所有输入按未命中计费，留足消息模板空间和思考输出。
export function quote(bytes) {
  guard(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= 8192, 'DeepSeek 请求大小不在许可范围');
  return (bytes + 2048) * 2 + outputLimit * 8;
}

function money(value) {
  const match = typeof value === 'string' && /^(0|[1-9]\d{0,6})(?:\.(\d{1,2}))?$/.exec(value);
  guard(match && Number(value) > 0, '请明确设置正数的保留余额和总预算，最多两位小数');
  return Number(match[1]) * 1_000_000 + Number((match[2] || '').padEnd(2, '0')) * 10_000;
}

export function policy(folder) {
  requireSubscription();
  const env = process.env;
  guard(env.DSH_OPS_DUAL === '1', 'DeepSeek 充值余额默认关闭');
  const data = localPath(env.DSH_OPS_DATA, '请显式指定 DSH_OPS_DATA 并预先创建独立数据目录');
  const home = localPath(env.DSH_OPS_DSH_HOME, '请指定独立登录的 DSH_OPS_DSH_HOME');
  const separate = (a, b) => {
    const rel = path.relative(a, b);
    return path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep);
  };
  const root = path.resolve(import.meta.dirname, '../..');
  guard((folder === undefined || data === folder) && separate(root,data) && separate(root,home) &&
    separate(home,data) && separate(data,home) && (!env.DSH_HOME || path.relative(env.DSH_HOME, home)),
    '请将数据和专用账号环境放在软件目录之外，使用互相独立的目录');
  const floorMicros = money(env.DSH_OPS_DEEPSEEK_FLOOR_CNY);
  guard(floorMicros >= 1_500_000, 'DeepSeek 充值余额保留线不能低于 1.50 元');
  const capMicros = money(env.DSH_OPS_DEEPSEEK_BUDGET_CNY);
  guard(capMicros >= quote(1), '总预算不足以预留一次请求');
  const dir = path.join(data, 'deepseek-budget');
  const binding = createHash('sha256').update(JSON.stringify([data, home, floorMicros, capMicros, price])).digest('hex');
  return { dir, home, binding, floorMicros, capMicros };
}

function filename(dir, init = false) {
  if (init) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); }
    catch { throw new Gate('账本目录已存在或不可用，不能重复初始化'); }
  }
  const file = path.join(localPath(dir, unavailable), 'prepaid.sqlite');
  if (init) fs.closeSync(fs.openSync(file, 'wx', 0o600));
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const stat = fs.lstatSync(file + suffix, { throwIfNoEntry: false });
    if (!suffix) guard(stat && (init || stat.size > 0), unavailable);
    guard(!stat || (stat.isFile() && stat.nlink === 1), unavailable);
  }
  return file;
}

function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = operation();
    db.exec('COMMIT');
    return value;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function metadata(db, settings) {
  const data = db.prepare('SELECT binding, reviewed FROM policy WHERE id=1').get();
  guard(data && data.binding === settings.binding && Number.isSafeInteger(data.reviewed), conflict);
  return data;
}

// 无 HTTP 入口。只有首次命令可创建账本。续核只改价格检查时间，永久保留所有预留。
export function configure(args) {
  const init = args[0] === '--init';
  guard(args.length === 2 && (init || args[0] === '--review-prices') && args[1] === confirmation,
    '核对官网全时段单价后，用 --init 或 --review-prices 加 ' + confirmation);
  const settings = policy();
  const db = new DatabaseSync(filename(settings.dir, init), { timeout: 3000 });
  try {
    db.exec('PRAGMA synchronous=FULL');
    transaction(db, () => {
      if (init) {
        db.exec('CREATE TABLE policy(id INTEGER PRIMARY KEY CHECK(id=1), binding TEXT NOT NULL, reviewed INTEGER NOT NULL) STRICT;' +
          'CREATE TABLE prepaid(id TEXT PRIMARY KEY, checked INTEGER NOT NULL, before INTEGER NOT NULL, ' +
          'amount INTEGER NOT NULL CHECK(amount>0), bytes INTEGER NOT NULL, after INTEGER, upper INTEGER) STRICT');
        db.prepare('INSERT INTO policy VALUES (1,?,?)').run(settings.binding, Date.now());
      } else {
        const { reviewed } = metadata(db, settings);
        guard(Date.now() >= reviewed, outdated);
        db.prepare('UPDATE policy SET reviewed=? WHERE id=1').run(Date.now());
      }
    });
  } finally { db.close(); }
}

export function budget(settings, readOnly = false) {
  const { floorMicros, capMicros } = settings;
  const db = new DatabaseSync(filename(settings.dir), { readOnly, timeout: readOnly ? 200 : 3000 });
  if (!readOnly) db.exec('PRAGMA synchronous=FULL');
  function status() {
    const { reviewed } = metadata(db, settings);
    const { reserved, unknown } = db.prepare('SELECT coalesce(sum(amount),0) reserved, count(*)-count(upper) unknown FROM prepaid').get();
    guard(Number.isSafeInteger(reserved) && reserved >= 0 && reserved <= capMicros, unavailable);
    const expires = reviewed + duration, remainingMicros = capMicros - reserved;
    const valid = !unknown && Date.now() >= reviewed && Date.now() < expires;
    const exhausted = valid && remainingMicros < quote(1);
    const reason = unknown ? '有 DeepSeek 请求尚未核清，已冻结后续派发' :
      !valid ? outdated : exhausted ? '剩余预算不足' : '';
    return { reason, exhausted, floorMicros, capMicros, reservedMicros:reserved, remainingMicros, expires };
  }
  function reserve({ balanceMicros, bytes, checked }) {
    return transaction(db, () => {
      const { reason, reservedMicros, remainingMicros, expires } = status();
      guard(!reason, reason);
      const now = Date.now();
      guard(Number.isSafeInteger(checked) && checked <= now && now - checked < freshness && now < expires,
        'DeepSeek 余额读数或价格已过期');
      const reserveMicros = quote(bytes);
      guard(reserveMicros <= remainingMicros, 'DeepSeek 剩余预算不足');
      // 另留一分钱取整余量。即使上笔尚未反映在钱包中，也要守住保留线。
      guard(Number.isSafeInteger(balanceMicros) && balanceMicros - reservedMicros - reserveMicros - 10000 >= floorMicros,
        'DeepSeek 充值余额不足或未知');
      const id = randomUUID();
      db.prepare('INSERT INTO prepaid (id,checked,before,amount,bytes) VALUES (?,?,?,?,?)')
        .run(id,checked,balanceMicros,reserveMicros,bytes);
      return { id, until:Math.min(checked+freshness,expires), quota:{
        provider:'deepseek-account', checked, balanceMicros, reserveMicros, bytes,
        remainingMicros:remainingMicros-reserveMicros, floorMicros, capMicros
      } };
    });
  }
  function complete(id, afterMicros, usage) {
    return transaction(db, () => {
      const row = db.prepare('SELECT * FROM prepaid WHERE id=? AND upper IS NULL').get(id);
      const { input, output } = usage;
      guard(row && Number.isSafeInteger(input) && input > 0 && input <= row.bytes + 2048 &&
        Number.isSafeInteger(output) && output > 0 && output <= outputLimit, 'DeepSeek 用量与预留不匹配');
      const upperMicros = input * 2 + output * 8;
      guard(Number.isSafeInteger(afterMicros) && afterMicros >= floorMicros &&
        upperMicros <= row.amount && row.before - afterMicros <= row.amount,
        'DeepSeek 余额变化异常，已冻结后续派发');
      db.prepare('UPDATE prepaid SET after=?,upper=? WHERE id=?').run(afterMicros,upperMicros,id);
      return { afterMicros, upperMicros };
    });
  }
  return { reserve, complete, status, close: () => db.close() };
}

if (import.meta.main ?? (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename)) {
  try {
    configure(process.argv.slice(2));
    console.log('已确认 Flash 价格，有效期 7 天。未请求模型，未释放任何预留。');
  } catch (error) {
    console.error(error instanceof Gate ? error.message : unavailable);
    process.exitCode = 1;
  }
}
