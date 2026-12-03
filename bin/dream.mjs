#!/usr/bin/env node
// dream.mjs — 长会话记忆整理（做梦机制 · 通用版）
//   --after-deploy [--files=a,b]   发版后 2 秒体检：新模块有没有在登记点登记 / 文档跟上没
//   --card --symptom=.. --cause=.. --fix=.. --lesson=..   当场写一张事实卡（去重）
//   --daily                        日结：新条目 -> 事实卡候选 + 口径冲突 + 陈旧段 + 遗忘 + 日志滚动 + 容量
//   --weekly                       周总账：INDEX 体积 + 卡生命周期 + 归档建议 + 遗忘清单；--apply 另写周报
//   --status                       生成现状卡片（机器生成，别手改）
//   默认全部 dry-run，加 --apply 才写文件。--days=30 调陈旧阈值，--strict 有告警就非 0 退出。
//
// 所有路径来自 kit.config.json：脚本同目录 / 上一级 / 上两级 / 当前目录逐级向上找，或 --config=路径 指定。
// 配置里的路径都相对配置文件所在目录（ROOT）解析。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TICK = String.fromCharCode(96);

function findConfig() {
  const arg = process.argv.find((a) => a.startsWith("--config="));
  if (arg) return path.resolve(arg.slice(9));
  const dirs = [HERE, path.resolve(HERE, ".."), path.resolve(HERE, "..", ".."), process.cwd()];
  for (const d of dirs) {
    const p = path.join(d, "kit.config.json");
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const CFG_PATH = findConfig();
if (!CFG_PATH) {
  console.error("dream: 找不到 kit.config.json（用 --config=路径 指定）");
  process.exit(2);
}
const ROOT = path.dirname(CFG_PATH);
let CFG = {};
try {
  CFG = JSON.parse(fs.readFileSync(CFG_PATH, "utf8"));
} catch (e) {
  console.error("dream: kit.config.json 解析失败：" + e.message);
  process.exit(2);
}

const P = {
  changelog: path.resolve(ROOT, CFG.changelog || "docs/changelog.md"),
  lessons: path.resolve(ROOT, CFG.lessons || "docs/lessons.md"),
  guardrails: path.resolve(ROOT, CFG.guardrails || "docs/guardrails.md"),
  index: path.resolve(ROOT, CFG.index || "docs/INDEX.md"),
  handoff: path.resolve(ROOT, CFG.handoff || "docs/handoff.md"),
  probes: path.resolve(ROOT, CFG.probes || "tools/probes.tsv"),
  probeDir: path.resolve(ROOT, CFG.probeDir || ".probe"),
  logDir: path.resolve(ROOT, CFG.logDir || "docs/logs"),
};
const STATE = path.resolve(ROOT, CFG.stateFile || path.join(path.relative(ROOT, P.logDir) || ".", ".dream-state.json"));

/* 可配的模式（别的仓库标题写法不一样时改这里，不用改代码）。
   patterns.retired / exempt 是段名（可带 ## 前缀，自动剥掉）；card / cardNo / cardState 是正则；
   entry 是一条额外条目正则，必须带命名分组 no 与 title。 */
const PT = CFG.patterns || {};
const headName = (s, d) => String(s || d).replace(/^#+\s*/, "").trim();
const HEAD = { retired: headName(PT.retired, "已废止口径"), exempt: headName(PT.exempt, "冲突检测豁免") };
const CARD_RE = new RegExp(PT.card || "^### ([A-Z]\\d+) · (.*)$");
const CARD_NO_RE = new RegExp(PT.cardNo || "^-\\s*条号[：:]\\s*(.*)$");
const CARD_STATE_RE = new RegExp(PT.cardState || "^-\\s*状态[：:]\\s*(.*)$");
const ENTRY_EXTRA = PT.entry ? new RegExp(PT.entry) : null;

const MODES = new Set(["card", "daily", "weekly", "after-deploy", "status"]);
const flags = {};
for (const a of process.argv.slice(2)) {
  if (a === "--apply") flags.apply = true;
  if (a === "--force") flags.force = true;
  else if (a === "--strict") flags.strict = true;
  else if (a.startsWith("--config=")) { /* findConfig 已处理 */ }
  else if (a.startsWith("--files=")) flags.files = a.slice(8).split(",").map((s) => s.trim()).filter(Boolean);
  else if (a.startsWith("--days=")) flags.days = Number(a.slice(7)) || 30;
  else if (a.startsWith("--forget-days=")) flags.forgetDays = Number(a.slice(14)) || 14;
  else if (a.startsWith("--log-keep=")) flags.logKeep = Number(a.slice(11)) || 30;
  else if (a.startsWith("--week-keep=")) flags.weekKeep = Number(a.slice(12)) || 12;
  else if (a.startsWith("--symptom=")) flags.symptom = a.slice(10);
  else if (a.startsWith("--cause=")) flags.cause = a.slice(8);
  else if (a.startsWith("--fix=")) flags.fix = a.slice(6);
  else if (a.startsWith("--lesson=")) flags.lesson = a.slice(9);
  else if (a.startsWith("--no=")) flags.no = a.slice(5);
  else if (a.startsWith("--state=")) flags.state = a.slice(8);
  else if (a.startsWith("--") && MODES.has(a.slice(2))) flags.mode = a.slice(2);
}
const DAYS = flags.days || CFG.staleDays || 30;           // 陈旧段落阈值
const F_DAYS = flags.forgetDays || CFG.forgetDays || 14; // 遗忘阈值
const MODE = flags.mode || "daily";

let warns = 0;
let reportFrom = 0;   // weekly 写周报时，从哪一行开始算「本周报内容」
const out = [];
const TAG = "[kit] ";
const line = (s) => out.push(s);
const ok = (s) => out.push("  OK   " + s);
const warn = (s) => { warns++; out.push("  WARN " + s); };
const skip = (s) => out.push("  --   " + s);

function read(p) { try { return fs.readFileSync(p, "utf8"); } catch { return null; } }
function write(p, s) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, "utf8"); }
function bytes(p) { try { return fs.statSync(p).size; } catch { return 0; } }
function kb(n) { return (n / 1024).toFixed(1) + " KB"; }
function jsonFile(relPath) {
  if (!relPath) return {};
  try { return JSON.parse(read(path.resolve(ROOT, relPath)) || "{}") || {}; } catch { return {}; }
}
function today() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}
function dayDiff(s) {
  const m = /(20\d{2})-(\d{2})-(\d{2})/.exec(s || "");
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const n = Date.now();
  return Math.round((Date.UTC(new Date(n).getUTCFullYear(), new Date(n).getUTCMonth(), new Date(n).getUTCDate()) - t) / 86400000);
}
function listMd(dir) {
  try { return fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => path.join(dir, f)); } catch { return []; }
}
function rel(p) { return path.relative(ROOT, p).split(path.sep).join("/"); }

// ---------- 改动记录解析 ----------
function parseEntries(text) {
  const lines = text.split(/\r?\n/);
  const list = [];
  let cur = null;
  for (const ln of lines) {
    const t = ln.trim();
    let m = /^## 第 (\d+) 条(?:\s*·\s*(.*))?$/.exec(t);
    let no = m ? +m[1] : null;
    let title = m ? (m[2] || "").trim() : "";
    if (!m) { m = /^## (\d+) · (.*)$/.exec(t); if (m) { no = +m[1]; title = m[2].trim(); } }
    if (!m) { m = /^## (\d+)[.、]\s*(.*)$/.exec(t); if (m) { no = +m[1]; title = m[2].trim(); } }
    if (!m) { m = /^## (\d+)[（(]([^）)]*)[）)]\s*(.*)$/.exec(t); if (m) { no = +m[1]; title = (m[3] || m[2] || "").trim(); } }
    if (!m) { m = /^## (20\d{2}-\d{2}-\d{2}) · (.*)$/.exec(t); if (m) { no = null; title = m[1] + " " + m[2].trim(); } }
    if (!m && ENTRY_EXTRA) {
      const mm = ENTRY_EXTRA.exec(t);
      if (mm) {
        const g = mm.groups || {};
        m = mm;
        no = /^\d+$/.test(String(g.no || "")) ? +g.no : null;
        title = String(g.title || "").trim();
      }
    }
    if (m) { if (cur) list.push(cur); cur = { no: no, title: title, date: no === null ? String((m.groups && m.groups.date) || m[1] || "") : "", body: [], pos: list.length + 1 }; continue; }
    /* 不认识的 ## 段落（模板行 / 早期版本 / 待办）当分节：结束当前条目，避免正文污染上一条 */
    if (/^## /.test(t) && !/^## YYYY-MM-DD/.test(t)) { if (cur) list.push(cur); cur = null; continue; }
    if (cur) cur.body.push(ln);
  }
  if (cur) list.push(cur);
  return list;
}

// ---------- 口径表（冲突检测） ----------
function deprecatedPairs() {
  const t = read(P.lessons) || "";
  const i = t.indexOf("## " + HEAD.retired);
  if (i < 0) return [];
  const seg = t.slice(i).split(/\r?\n## /)[0];
  const pairs = [];
  for (const ln of seg.split(/\r?\n/)) {
    const m = /^-\s*(.+?)\s*→\s*(.+?)\s*(?:#\s*(.*))?$/.exec(ln.trim());
    if (m) pairs.push({ old: m[1].trim(), now: m[2].trim(), from: (m[3] || "").trim() });
  }
  return pairs;
}
function codeFiles() {
  const found = [];
  const skipData = CFG.skipDataFiles || [];
  for (const d of (CFG.scanCodeDirs || [])) {
    const abs = path.resolve(ROOT, d);
    let files = [];
    try { files = fs.readdirSync(abs); } catch { continue; }
    for (const f of files) {
      if (!/\.(m?js|py|ts)$/.test(f)) continue;
      if (skipData.includes(f)) continue;
      found.push(path.join(abs, f));
    }
  }
  for (const h of (CFG.scanHtmlFiles || [])) {
    const p = path.resolve(ROOT, h);
    if (fs.existsSync(p)) found.push(p);
  }
  return found;
}
function scanFiles() {
  const files = [];
  const agents = path.join(ROOT, "AGENTS.md");
  if (fs.existsSync(agents)) files.push(agents);
  for (const d of (CFG.scanMarkdownDirs || ["docs"])) {
    for (const f of listMd(path.resolve(ROOT, d))) {
      if (f === P.changelog || f === P.lessons) continue;
      files.push(f);
    }
  }
  for (const f of codeFiles()) files.push(f);
  return files;
}
/* 注释提取：整行注释直接取，行尾注释取 // 或 <!-- 之后。
   HTML 只认整行注释——那里 // 多半是 https:// 之类，扫行尾会误报。 */
function commentOf(ln, whole) {
  const t = ln.trim();
  if (!t) return "";
  if (/^(\/\/|\/\*|\*|<!--)/.test(t)) return t;
  if (whole) return "";
  const i = ln.indexOf("//");
  if (i >= 0) return ln.slice(i);
  const j = ln.indexOf("<!--");
  return j >= 0 ? ln.slice(j) : "";
}
/* 豁免清单：lessons 的「## 冲突检测豁免」段，每行一个子串 */
function exempts() {
  const t = read(P.lessons) || "";
  const i = t.indexOf("## " + HEAD.exempt);
  if (i < 0) return [];
  const seg = t.slice(i).split(/\r?\n## /)[0];
  return seg.split(/\r?\n/).map((l) => l.replace(/^-\s*/, "").trim()).filter((l) => l && !l.startsWith("#") && !l.startsWith("每行"));
}
function checkConflicts() {
  const pairs = deprecatedPairs();
  line("## 冲突检测（旧口径残留）");
  if (!pairs.length) { skip("lessons 里没有 已废止口径 段"); return; }
  let hit = 0;
  const ex = exempts();
  for (const p of pairs) {
    for (const f of scanFiles()) {
      const t = read(f);
      if (!t) continue;
      const isCode = /\.(m?js|py|ts)$/.test(f);
      const rows = t.split(/\r?\n/);
      rows.forEach((ln, i) => {
        if (!ln.includes(p.old)) return;
        if (isCode && commentOf(ln).indexOf(p.old) < 0) return; // 代码只认注释里的旧口径
        if (p.now && ln.includes(p.now) && ln.includes("→")) return; // 口径表自身的行
        if (ex.some((e) => ln.includes(e))) return; // 显式豁免
        hit++;
        warn(rel(f) + ":" + (i + 1) + " 还在用旧口径「" + p.old + "」（现为「" + p.now + "」" + (p.from ? "，" + p.from : "") + "）");
      });
    }
  }
  if (!hit) ok(pairs.length + " 组口径无残留（文档 + 代码注释）");
}

// ---------- 陈旧段落 ----------
function checkStale() {
  line("## 陈旧段落（会话交接）");
  const t = read(P.handoff);
  if (!t) { skip("会话交接文件不存在"); return; }
  const secs = t.split(/\r?\n(?=## )/);
  let n = 0;
  for (const s of secs) {
    const head = s.split(/\r?\n/)[0];
    const d = dayDiff(head);
    if (d === null) continue;
    if (d <= DAYS) continue;
    n++;
    warn(head.replace(/^#+\s*/, "") + " 已有 " + d + " 天未更新（阈值 " + DAYS + "）");
  }
  if (!n) ok("没有超过 " + DAYS + " 天的带日期段落");
}

// ---------- 遗忘：探针与临时文件 ----------
function referenced(name) {
  const places = [P.index, P.handoff, P.guardrails, ...listMd(P.logDir)];
  for (const d of (CFG.scanMarkdownDirs || ["docs"])) places.push(...listMd(path.resolve(ROOT, d)));
  for (const p of places) {
    const t = read(p);
    if (t && t.includes(name)) return rel(p);
  }
  for (const f of codeFiles()) {
    const t = read(f);
    if (t && t.includes(name)) return rel(f);
  }
  /* 探针之间互相引用（夹具只被别的探针读）也要算引用，否则归档会把夹具搬走、留下跑不动的脚本 */
  try {
    for (const f of fs.readdirSync(P.probeDir).filter((x) => /\.(m?js)$/.test(x))) {
      const t = read(path.join(P.probeDir, f));
      if (t && t.includes(name)) return rel(path.join(P.probeDir, f));
    }
  } catch {}
  return null;
}
function forgetList(verbose) {
  line("## 遗忘候选（探针目录与临时文件）");
  let files = [];
  try { files = fs.readdirSync(P.probeDir).filter((f) => /\.(m?js|json|png)$/.test(f)); } catch {}
  const old = [];
  let total = 0;
  for (const f of files) {
    const p = path.join(P.probeDir, f);
    let st; try { st = fs.statSync(p); } catch { continue; }
    const age = Math.round((Date.now() - st.mtimeMs) / 86400000);
    if (age < F_DAYS) continue;
    const stem = f.replace(/\.[a-z0-9]+$/i, "");
    if (referenced(f) || referenced(stem)) continue;
    old.push({ f, age, size: st.size });
    total += st.size;
  }
  old.sort((a, b) => b.size - a.size);
  if (!old.length) { ok("没有 " + F_DAYS + " 天以上且无人引用的探针"); return { n: 0, total: 0 }; }
  const cap = verbose ? 15 : 12;
  const show = old.slice(0, cap);
  for (const o of show) warn(rel(P.probeDir) + "/" + o.f + " " + o.age + " 天未动 · " + kb(o.size) + " · 无引用");
  if (old.length > show.length) line("  ... 另有 " + (old.length - show.length) + " 个同条件文件（按体积降序，只列前 " + cap + "）");
  line("  合计 " + old.length + " 个 / " + kb(total) + "；只出清单，不删。");
  return { n: old.length, total };
}

// ---------- 发版体检 ----------
function changedFiles() {
  if (flags.files) return flags.files;
  try {
    const s = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" });
    if (s) return s.split(/\r?\n/).map((l) => l.slice(3).trim()).filter(Boolean);
    const last = execFileSync("git", ["diff", "--name-only", "HEAD~1", "HEAD"], { cwd: ROOT, encoding: "utf8" });
    return last.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch { return []; }
}
function afterDeploy() {
  const files = changedFiles();
  line("## 发版体检（" + today() + "）");
  if (!files.length) { skip("拿不到改动文件列表，用 --files=路径A,路径B 指定"); return; }
  line("  改动 " + files.length + " 个文件：" + files.slice(0, 8).join(", ") + (files.length > 8 ? " ..." : ""));
  const reg = CFG.moduleRegistry || null;
  const idx = read(P.index) || "";
  const freshHours = (reg && reg.freshHours) || 6;
  /* 只有最近若干小时内真改过的模块才核对登记：工作区长期有脏文件，按 git status 判会永久刷屏 */
  const fresh = (f) => { try { return Date.now() - fs.statSync(path.resolve(ROOT, f)).mtimeMs < freshHours * 3600 * 1000; } catch { return false; } };
  let mods = [];
  if (reg && reg.pattern) {
    const re = new RegExp(reg.pattern);
    mods = files.filter((f) => re.test(f) && fresh(f));
  }
  let bad = 0;
  for (const f of mods) {
    const base = path.basename(f);
    const where = [];
    for (const pt of (reg.points || [])) {
      const body = read(path.resolve(ROOT, pt.file)) || "";
      const tpl = pt.template || "{name}";
      const needle = tpl.replace("{name}", base).replace("{stem}", base.replace(/\.[^.]+$/, ""));
      if (!body.includes(needle)) where.push((pt.label || pt.file) + " 没登记");
    }
    if (idx && !idx.includes(base)) where.push("索引文件没有这一行");
    if (where.length) { bad++; warn(base + "：" + where.join(" / ")); }
  }
  if (mods.length && !bad) ok(mods.length + " 个新模块在 " + ((reg && reg.points) || []).length + " 处登记齐全");
  if (!mods.length) skip("本次没有命中模块规则的改动（" + ((reg && reg.pattern) || "未配置 moduleRegistry") + "）");
  checkProbes(files);
  const h = read(P.handoff) || "";
  if (h && !h.includes(today())) warn("会话交接里没有今天的日期（" + today() + "）：当前状态段没更新");
  else if (h) ok("会话交接的当前状态是今天");
  const allowed = CFG.allowedRoots || ["docs"];
  const allowedRootFiles = CFG.allowedRootFiles || ["AGENTS.md"];
  const dirty = files.filter((f) => {
    if (allowedRootFiles.includes(f)) return false;
    return !allowed.some((r) => f === r || f.startsWith(r.replace(/\/$/, "") + "/"));
  });
  if (dirty.length) line("  另注意工作区里还有 " + dirty.length + " 个计划外的改动：" + dirty.slice(0, 5).join(", "));
}

// 探针登记核对：新写的探针必须进登记表，否则没人会跑它
function checkProbes(files) {
  const reg = read(P.probes) || "";
  const known = new Set();
  let rows = 0;
  for (const ln of reg.split(/\r?\n/)) {
    if (!ln.trim() || ln.trim().startsWith("#")) continue;
    const cols = ln.split("\t").map((s) => s.trim());
    if (cols[0]) { known.add(cols[0]); rows++; }
    if (cols[1]) known.add(cols[1]);
  }
  let names = [];
  try { names = fs.readdirSync(P.probeDir).filter((f) => f.endsWith(".js")); } catch (e) { return; }
  const probeRel = rel(P.probeDir) + "/";
  const touched = new Set(files.filter((f) => f.startsWith(probeRel)).map((f) => path.basename(f)));
  let cutoff = 0;
  try { cutoff = fs.statSync(P.probes).mtimeMs; } catch (e) { cutoff = Date.now(); }
  const prefix = CFG.probeNameFilter ? new RegExp(CFG.probeNameFilter) : null;
  const freshProbes = names.filter((f) => {
    if (prefix && !prefix.test(f)) return false;
    if (known.has(f) || known.has(f.replace(/\.js$/, ""))) return false;
    if (touched.has(f)) return true;
    try { return fs.statSync(path.join(P.probeDir, f)).mtimeMs > cutoff; } catch (e) { return false; } // 登记表之后新写的
  });
  if (!known.size) { warn("探针登记表不存在或为空：" + rel(P.probes)); return; }
  if (freshProbes.length) warn("这些探针还没登记到 " + rel(P.probes) + "：" + freshProbes.slice(0, 6).join(", ") + (freshProbes.length > 6 ? " ..." : ""));
  else ok("探针登记表齐全（" + rows + " 行）");
}

// ---------- 事实卡 ----------
function sortKey() {
  const t = read(P.lessons) || "";
  const groups = t.split(/\r?\n(?=## )/);
  for (const g of groups.reverse()) {
    const m = /^## ([A-Z]) · /.exec(g);
    if (!m) continue;
    const nums = [...g.matchAll(/^### ([A-Z])(\d+) · /gm)].map((x) => +x[2]);
    return { letter: m[1], n: nums.length ? Math.max(...nums) + 1 : 1 };
  }
  return { letter: "A", n: 1 };
}
function writeCard() {
  const s = (flags.symptom || "").trim();
  if (!s) { warn("--card 需要 --symptom=…（至少写症状）"); return; }
  const t = read(P.lessons) || "";
  if (t.includes(s)) { skip("已有同症状的卡：" + s); return; }
  const k = sortKey();
  const id = k.letter + k.n;
  const card = [
    "",
    "### " + id + " · " + s,
    "- 条号：" + (/^\d+$/.test(String(flags.no || "")) ? "第 " + flags.no + " 条" : (flags.no || "（未标）")),
    "- 症状：" + s,
    "- 根因：" + (flags.cause || "（待补）"),
    "- 修法：" + (flags.fix || "（待补）"),
    "- 教训：" + (flags.lesson || "（待补）"),
    "- 状态：" + (flags.state || "生效"),
  ].join("\n");
  line("## 写卡");
  line("  " + id + " · " + s);
  if (!flags.apply) { skip("dry-run：加 --apply 才写入 " + rel(P.lessons)); return; }
  write(P.lessons, t.replace(/\s*$/, "") + "\n" + card + "\n");
  ok("已写入 " + rel(P.lessons));
}

// ---------- 状态与日志 ----------
function loadState() { try { return JSON.parse(read(STATE) || "{}"); } catch { return {}; } }
function saveState(s) { write(STATE, JSON.stringify(s, null, 2) + "\n"); }
function writeLog(body) {
  if (!flags.apply) return;
  const p = path.join(P.logDir, "dream-" + today() + ".md");
  const head = read(p) ? "" : "# 做梦日志 " + today() + "\n\n";
  write(p, (read(p) || head) + "\n## " + MODE + " " + new Date().toTimeString().slice(0, 8) + "\n" + body + "\n");
}

// ---------- 卫生：日志滚动 / lessons 容量 / guardrails 容量 ----------
const LOG_KEEP = flags.logKeep || CFG.logKeep || 30;
function rotateLogs() {
  line("## 日志滚动（保留 " + LOG_KEEP + " 天）");
  let files = [];
  try { files = fs.readdirSync(P.logDir).filter((f) => /^dream-\d{4}-\d{2}-\d{2}\.md$/.test(f)); } catch {}
  const gone = files.filter((f) => { const d = dayDiff(f); return d !== null && d > LOG_KEEP; });
  if (!gone.length) { ok(files.length + " 个日志都在 " + LOG_KEEP + " 天内"); return; }
  const total = gone.reduce((s, f) => s + bytes(path.join(P.logDir, f)), 0);
  if (!flags.apply) { skip("可删除 " + gone.length + " 个 / " + kb(total) + "（dry-run，加 --apply 才删）"); return; }
  let n = 0;
  for (const f of gone) { try { fs.unlinkSync(path.join(P.logDir, f)); n++; } catch {} }
  ok("删除 " + n + " 个过期日志 / " + kb(total) + "，剩 " + (files.length - n) + " 个");
}
function lessonsGuard() {
  line("## lessons 容量");
  const t = read(P.lessons) || "";
  if (!t) { skip("lessons 文件不存在"); return; }
  const MAX = CFG.lessonsMaxLines || 300;
  const lines = t.split(/\r?\n/).length;
  const groups = {};
  for (const m of t.matchAll(/^### ([A-Z])(\d+) · /gm)) groups[m[1]] = (groups[m[1]] || 0) + 1;
  const cards = Object.values(groups).reduce((a, b) => a + b, 0);
  const shape = Object.keys(groups).sort().map((k) => k + " 组 " + groups[k]).join(" · ");
  line("  " + lines + " 行 / " + cards + " 张卡（" + shape + "）");
  if (lines > MAX) warn("lessons 已 " + lines + " 行，超过 " + MAX + " 行上限：按组合并同类卡（" + shape + "）");
  else ok("在 " + MAX + " 行上限内（余 " + (MAX - lines) + " 行）");
}
function guardrailsGuard() {
  line("## 别倒退清单（guardrails）容量");
  const t = read(P.guardrails);
  if (!t) { skip("guardrails 文件不存在（" + rel(P.guardrails) + "）"); return; }
  const MAX = CFG.guardrailsMaxLines || 200;
  const lines = t.split(/\r?\n/).length;
  const bullets = (t.match(/^\s*[-*]\s+/gm) || []).length;
  line("  " + lines + " 行 / " + bullets + " 条");
  if (lines > MAX) warn("guardrails 已 " + lines + " 行，超过 " + MAX + " 行：删掉已被代码或闸门接管的条目");
  else ok("在 " + MAX + " 行上限内（余 " + (MAX - lines) + " 行）");
}

// ---------- 卡的生命周期（weekly 用） ----------
function cardStates() {
  const t = read(P.lessons) || "";
  const cards = [];
  let cur = null;
  for (const ln of t.split(/\r?\n/)) {
    const m = CARD_RE.exec(ln);
    if (m) { if (cur) cards.push(cur); cur = { id: m[1], title: m[2].trim(), no: "", state: "生效" }; continue; }
    if (/^## /.test(ln)) { if (cur) cards.push(cur); cur = null; continue; }
    if (!cur) continue;
    const no = CARD_NO_RE.exec(ln.trim());
    if (no) { cur.no = no[1].trim(); continue; }
    const st = CARD_STATE_RE.exec(ln.trim());
    if (st) cur.state = st[1].trim();
  }
  if (cur) cards.push(cur);
  return cards;
}
function cardLifecycle() {
  line("### 卡的生命周期");
  const cards = cardStates();
  const retired = cards.filter((c) => /已废止|已合并/.test(c.state));
  const alive = cards.length - retired.length;
  line("  共 " + cards.length + " 张：" + alive + " 生效 / " + retired.length + " 已废止或已合并");
  const ch = read(P.changelog) || "";
  const archives = (CFG.changelogArchive || []).map((p) => read(path.resolve(ROOT, p)) || "");
  const numbers = new Set();
  for (const m of (ch + "\n" + archives.join("\n")).matchAll(/^## (?:第 )?(\d+)(?:[ ·.]|$)/gm)) numbers.add(m[1]);
  const dangling = cards.filter((c) => { const m = /第\s*(\d+)\s*条/.exec(c.no); return m && !numbers.has(m[1]); });
  if (dangling.length) dangling.slice(0, 6).forEach((c) => warn(c.id + " 的条号 " + c.no + " 在改动记录里找不到（卡可能来自归档或写错条号）"));
  else ok("所有带的条号都能在改动记录/归档里找到对应条目");
  const groups = {};
  for (const c of cards) { const g = c.id[0]; groups[g] = (groups[g] || 0) + 1; }
  line("  分组：" + Object.keys(groups).sort().map((g) => g + " 组 " + groups[g]).join(" · "));
  const retiredList = retired.map((c) => c.id + "（" + c.state.replace(/（.*$/, "") + "）");
  if (retiredList.length) line("  已退役：" + retiredList.join(" "));
}
// ---------- 周报落盘 ----------
const WEEK_KEEP = flags.weekKeep || CFG.weekKeep || 12;
function writeWeeklyReport(body) {
  const file = path.join(P.logDir, "周报-" + today() + ".md");
  write(file, "# 周报 · " + today() + "\n\n> 由 dream.mjs --weekly --apply 生成，只读不改；最新的在最前，保留 " + WEEK_KEEP + " 期。\n\n" + body + "\n");
  let list = [];
  try { list = fs.readdirSync(P.logDir).filter((f) => /^周报-\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().reverse(); } catch {}
  for (const f of list.slice(WEEK_KEEP)) { try { fs.unlinkSync(path.join(P.logDir, f)); } catch {} }
  return file;
}

// ---------- 日结 ----------
function daily() {
  const st0 = loadState();
  if (flags.apply && !flags.force && st0.lastRun === today() && st0.lastPos === parseEntries(read(P.changelog) || "").length) {
    line("## 日结（" + today() + "）");
    skip("今天已经跑过（lastRun = " + st0.lastRun + "），加 --force 可重跑；水位/日志都不动");
    return;
  }
  const ch = read(P.changelog);
  line("## 日结（" + today() + "）");
  if (!ch) { warn("改动记录读不到（" + rel(P.changelog) + "）"); return; }
  const entries = parseEntries(ch);
  if (!entries.length) warn("改动记录解析到 0 条：条目标题写法可能没被识别（多条正则已内置；不同写法用 patterns.entry 配一条带命名分组 no/title 的正则）");
  const st = loadState();
  const maxPos = entries.length;
  const boot = !st.lastPos;
  let lastPos = st.lastPos || maxPos;
  if (lastPos > maxPos) { warn("水位 " + lastPos + " 越界（改动记录只有 " + maxPos + " 条，可能刚切过档）→ 重置为 " + maxPos + "，历史条目不倒灌"); lastPos = maxPos; if (flags.apply) { st.lastPos = maxPos; saveState(st); } }
  if (boot) skip("首次运行：水位从第 " + maxPos + " 条（按文件顺序）开始，历史条目不倒灌");
  const label = (e) => (e.no ? "第" + e.no + "条" : e.date + " 段");
  const freshEntries = entries.filter((e) => e.pos > lastPos);
  if (!freshEntries.length) skip("没有新条目（水位 = 第 " + lastPos + " 条 / 共 " + maxPos + " 条）");
  for (const e of freshEntries) {
    const body = e.body.join(" ");
    const root = /根因[：:]([^。\n]{6,80})/.exec(body.slice(0, 1400));
    line("  " + label(e) + " · " + (e.title || "(无标题)").slice(0, 60));
    if (root) line("      根因摘要：" + root[1].trim());
  }
  const ltext = read(P.lessons) || "";
  const noCard = freshEntries.filter((e) => {
    if (e.no) return !(new RegExp("第\\s*" + e.no + "\\s*条").test(ltext) || new RegExp("条号：\\s*" + e.no + "\\s*(?:\\n|$)").test(ltext));
    const key = (e.title || "").slice(0, 12).replace(/（.*$/, "");
    return key && !ltext.includes(key);
  });
  if (noCard.length) warn(noCard.length + " 条新改动还没摘成事实卡：" + noCard.map(label).join(" "));
  const nextPos = freshEntries.length ? Math.max(...freshEntries.map((e) => e.pos)) : lastPos;
  if (flags.apply) { st.lastPos = nextPos; st.lastRun = today(); saveState(st); ok("水位推进到第 " + nextPos + " 条 / 共 " + maxPos + " 条"); }
  else skip("dry-run：水位不动" + (freshEntries.length ? "（加 --apply 推进到第 " + nextPos + " 条）" : ""));
}

// ---------- 周总账 ----------
function weekly() {
  const startIdx = reportFrom || out.length;
  line("## 周总账（" + today() + "）");
  line("### INDEX 体积核对");
  const idx = read(P.index) || "";
  if (!idx) warn("索引文件不存在（" + rel(P.index) + "）");
  else {
    const rowRe = new RegExp("^\\|\\s*" + TICK + "([^" + TICK + "]+\\.md)" + TICK + "[^\\n]*$", "gm");
    const rows = [...idx.matchAll(rowRe)]
      .filter((m) => !/[*]|YYYY/.test(m[1]))
      .map((m) => { const kbs = [...m[0].matchAll(/([\d.]+) KB/g)]; return { path: m[1], size: kbs.length ? kbs[kbs.length - 1][1] : "0" }; });
    let drift = 0;
    for (const r of rows) {
      const p = path.resolve(ROOT, r.path);
      const real = bytes(p) / 1024;
      if (!Number(r.size)) continue;
      if (!real) { warn(r.path + " 在索引里但文件不存在"); drift++; continue; }
      if (Math.abs(real - Number(r.size)) > Math.max(2, real * 0.25)) { warn(r.path + " 索引写 " + r.size + " KB，实际 " + real.toFixed(1) + " KB"); drift++; }
    }
    if (!drift) ok(rows.length + " 行体积与磁盘一致");
  }
  line("### 归档建议");
  const h = read(P.handoff) || "";
  const archiveAfter = CFG.archiveAfterDays || 90;
  const secs = h.split(/\r?\n(?=## )/).filter((s) => { const d = dayDiff(s.split(/\r?\n/)[0]); return d !== null && d > archiveAfter; });
  const arc = (CFG.changelogArchive || [])[0];
  const arcDir = arc ? path.dirname(arc) + "/" : "归档目录/";
  if (!secs.length) ok("会话交接里没有超过 " + archiveAfter + " 天的段落");
  else secs.forEach((s) => warn("可归档到 " + arcDir + "：" + s.split(/\r?\n/)[0].replace(/^#+\s*/, "")));
  forgetList(true);
  guardrailsGuard();
  cardLifecycle();
  if (flags.apply) {
    const body = out.slice(startIdx).join("\n");
    const f = writeWeeklyReport(body);
    ok("周报已写 " + rel(f));
  } else skip("dry-run：加 --apply 才写 " + rel(path.join(P.logDir, "周报-" + today() + ".md")));
}

// ---------- 现状卡片（机器生成） ----------
function statusCard() {
  const st = jsonFile(CFG.status && CFG.status.file);
  const bd = jsonFile(CFG.status && CFG.status.buildFile);
  const dep = jsonFile(CFG.status && CFG.status.deployFile);
  const now = Math.floor(Date.now() / 1000);
  const segs = (CFG.status && CFG.status.sections) || [];
  const ago = (s) => s == null ? "没心跳" : s < 90 ? s + " 秒前" : s < 5400 ? Math.round(s / 60) + " 分钟前" : s < 172800 ? (s / 3600).toFixed(1) + " 小时前" : Math.round(s / 86400) + " 天前";
  /* 心跳字段名也能配：status.fields = {beat, ok, count, msg}；
     版本/发布的键名用 status.buildKeys / status.deployKeys（按顺序取第一个存在的）。 */
  const SF = (CFG.status && CFG.status.fields) || {};
  const fB = SF.beat || "beat", fO = SF.ok || "ok", fC = SF.count || "count", fM = SF.msg || "msg";
  const pick = (obj, keys) => { for (const k of keys) { if (obj && obj[k] !== undefined) return obj[k]; } return undefined; };
  const bKeys = (CFG.status && CFG.status.buildKeys) || ["d", "version"];
  const bTKeys = (CFG.status && CFG.status.buildTimeKeys) || ["t", "time"];
  const dUrlKeys = (CFG.status && CFG.status.deployUrlKeys) || ["url"];
  const dTKeys = (CFG.status && CFG.status.deployTimeKeys) || ["time"];
  const rows = segs.map((it) => {
    const v = st[it.key] || {};
    const bv = v[fB];
    const bsec = typeof bv === "number" && bv > 1e11 ? Math.floor(bv / 1000) : bv; // 毫秒与秒都认
    return { label: it.label || it.key, age: bsec ? now - bsec : null, ok: v[fO] !== false, count: v[fC] === undefined ? null : v[fC], msg: String(v[fM] || "").slice(0, 70) };
  });
  const old = rows.filter((r) => r.age != null).sort((a, b) => b.age - a.age)[0];
  const cl = parseEntries(read(P.changelog) || "");
  const lastE = cl.length ? cl[cl.length - 1] : null;
  const lastLabel = lastE ? (lastE.no ? "第 " + lastE.no + " 条" : (lastE.date || "?") + " 段") : "?";
  const prov = (read(P.probes) || "").split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("#")).map((l) => l.split("\t"));
  const defCol = CFG.probeDefault === undefined ? 4 : CFG.probeDefault;
  const defN = prov.filter((c) => String(c[defCol] || "").trim() === "1").length;
  const cards = cardStates();
  const lines = [
    "# 当前状态（机器生成，别手改）", "",
    "> 由 dream.mjs --status --apply 生成（每天日结时自动刷新）。",
    "> 数据来自 " + [CFG.changelog, CFG.probes].filter(Boolean).join(" / ") + "。", "",
    "- 生成时间：" + new Date().toLocaleString("zh-CN", { hour12: false }),
    "- 版本标识：" + (pick(bd, bKeys) || "?") + "（" + (pick(bd, bTKeys) || "?") + "）",
    "- 发布地址：" + (pick(dep, dUrlKeys) || "无") + (pick(dep, dTKeys) ? "（" + new Date(pick(dep, dTKeys) * 1000).toLocaleString("zh-CN", { hour12: false }) + "）" : ""),
    "- 改动记录：" + lastLabel + "（" + (bytes(P.changelog) / 1024).toFixed(1) + " KB）",
    "- 探针：" + prov.length + " 条 / 默认 " + defN + " 条；事实卡：" + cards.length + " 张",
    "",
  ];
  if (rows.length) {
    lines.push("## 环节（心跳）", "", "| 环节 | 状态 | 心跳 | 条数 | 说明 |", "|---|---|---|---|---|");
    for (const r of rows) lines.push("| " + r.label + " | " + (r.ok ? "ok" : "FAIL") + " | " + ago(r.age) + " | " + (r.count == null ? "—" : r.count) + " | " + r.msg.replace(/\|/g, "/") + " |");
    const staleSec = CFG.staleBeatSeconds || 1800;
    if (old && old.age > staleSec) lines.push("", "> 最旧的心跳：" + old.label + " · " + ago(old.age) + "（超过 " + Math.round(staleSec / 60) + " 分钟要查）");
    lines.push("");
  }
  const text = lines.join("\n");
  const f = path.join(P.logDir, CFG.statusCardName || "current.md");
  if (!flags.apply) { line(text.split("\n").slice(0, 9).join("\n")); skip("dry-run：加 --apply 才写 " + rel(f)); return; }
  write(f, text);
  ok("现状卡片已刷新 " + rel(f) + "（" + (bytes(f) / 1024).toFixed(1) + " KB）");
}

// ---------- main ----------
line(TAG + "# dream " + MODE + (flags.apply ? " (apply)" : " (dry-run)") + " · " + today());
line(TAG + "这不是目标仓库自带的闸门；仓库已有自己的 dream/verify 时，别用这份代替它。");
if (MODE === "after-deploy") afterDeploy();
else if (MODE === "card") writeCard();
else if (MODE === "status") statusCard();
else if (MODE === "weekly") { reportFrom = out.length; daily(); checkConflicts(); checkStale(); weekly(); rotateLogs(); lessonsGuard(); }
else {
  // 每天一次闸放在最外层：这一天跑完就别再追加日志块（否则每 5 分钟一块，一天几百 KB）
  const stG = loadState();
  const upToDate = stG.lastPos === parseEntries(read(P.changelog) || "").length;
  if (flags.apply && !flags.force && stG.lastRun === today() && upToDate) {
    console.log(TAG + "dream daily: 今天已经跑过（lastRun = " + stG.lastRun + "，水位 = 第 " + stG.lastPos + " 条），跳过；加 --force 可重跑");
    process.exit(0);
  }
  daily(); checkConflicts(); checkStale(); forgetList(false); rotateLogs(); lessonsGuard(); guardrailsGuard();
  if (flags.apply) statusCard();
}

line("");
line(TAG + (warns ? "结论：" + warns + " 条告警" + (flags.apply ? "（已写入）" : "（dry-run，未改任何文件）") : "结论：干净"));
const text = out.join("\n");
console.log(text);
writeLog(text);
process.exit(flags.strict && warns ? 1 : 0);
