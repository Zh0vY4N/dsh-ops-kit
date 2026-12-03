#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""verify.py — 发版前的静态闸门（通用版）

  python verify.py               静态检查：node --check 配置里所有 syntaxGlobs + 内联脚本解析
  python verify.py --probes      再加登记表里标记为默认的探针（慢）
  python verify.py --probes=all  全跑；--probes=名字1,名字2 点名跑
  python verify.py --changed     只验本次改动（git），并挑覆盖这些文件的探针
  python verify.py --quiet       只打结论

任何一项失败都非 0 退出。发布脚本在 audit 通过后调用它，失败即中止发布。

配置来自 kit.config.json（脚本同目录 / 上一级 / 上两级 / 当前目录逐级向上找，或 --config=路径）：
  syntaxGlobs   要 node --check 的文件通配，相对仓库根
  inlineHtml    {"file": "页面.html", "parser": ""}；file 必填，parser 留空走内置解析
  probes        探针登记表 .tsv 路径（列：id / 文件 / 说明 / 覆盖 / 默认 / 覆盖文件通配）
  probeDefault  "默认" 那一列的 0 基下标，默认 4
"""
import glob
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile

# Windows 下从无控制台的宿主起的进程会新开黑窗，所有 spawn 都必须带 CREATE_NO_WINDOW
NO_WIN = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0

try:  # Windows 控制台默认 GBK，中文结论会乱码
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
QUIET = "--quiet" in sys.argv
TAG = "[kit] "  # 结论行固定前缀：和仓库自带的 verify 区分开
CHANGED = "--changed" in sys.argv


def find_config():
    for a in sys.argv:
        if a.startswith("--config="):
            return os.path.abspath(a.split("=", 1)[1])
    cands = [HERE, os.path.dirname(HERE), os.path.dirname(os.path.dirname(HERE)), os.getcwd()]
    for d in cands:
        p = os.path.join(d, "kit.config.json")
        if os.path.exists(p):
            return p
    return None


CFG_PATH = find_config()
if not CFG_PATH:
    print(TAG + "verify FAIL: 找不到 kit.config.json（用 --config=路径 指定）", flush=True)
    sys.exit(2)
ROOT = os.path.dirname(CFG_PATH)


def pick_tmpdir():
    """挑一个真能写的临时目录。

    不能信 tempfile.gettempdir()：受限环境里它会退回 getcwd()，而插件/服务进程的
    工作目录常常是只读的安装目录，于是 mkstemp 抛 PermissionError。这里逐个候选试写，
    第一个写得进去的即用；全都不行就返回 None（交给 mkstemp 用系统默认，失败照旧报错）。
    """
    cands = []
    for name in ("KIT_TMPDIR", "TMPDIR", "TEMP", "TMP"):
        v = os.environ.get(name)
        if v:
            cands.append(v)
    try:
        cands.append(tempfile.gettempdir())
    except Exception:
        pass
    cands.append(os.path.join(ROOT, ".kit-tmp"))
    cands.append(os.getcwd())
    for c in cands:
        try:
            os.makedirs(c, exist_ok=True)
            probe = os.path.join(c, ".kit-tmp-probe")
            with open(probe, "w", encoding="utf-8") as f:
                f.write("1")
            os.remove(probe)
            return c
        except Exception:
            continue
    return None


TMPDIR = pick_tmpdir()
try:
    with open(CFG_PATH, encoding="utf-8") as f:
        CFG = json.load(f)
except Exception as e:
    print(TAG + "verify FAIL: kit.config.json 解析失败：%s" % e, flush=True)
    sys.exit(2)

def _inline_list(raw):
    """inlineHtml 三种写法都吃：{"file":...} / [{"file":...}, ...] / "path.html"。"""
    if isinstance(raw, dict):
        return [raw] if raw.get("file") else []
    if isinstance(raw, str):
        return [{"file": raw}]
    if isinstance(raw, list):
        return [x for x in raw if isinstance(x, dict) and x.get("file")]
    return []


SYNTAX_GLOBS = CFG.get("syntaxGlobs") or []
INLINE_LIST = _inline_list(CFG.get("inlineHtml"))
# 探针执行器可换：probeCommand 模板，支持 {node} {python} {file}；默认 node <file>
PROBE_CMD = str(CFG.get("probeCommand") or "").strip()
PROBE_REG = os.path.join(ROOT, CFG["probes"]) if CFG.get("probes") else ""
PROBE_DEFAULT_COL = int(CFG.get("probeDefault", 4))

# 探针选择：不带 --probes 不跑；--probes 跑默认的；--probes=all 全跑；--probes=a,b 点名跑
PROBE_SEL = ""
for _a in sys.argv:
    if _a == "--probes":
        PROBE_SEL = "default"
    elif _a.startswith("--probes="):
        PROBE_SEL = _a.split("=", 1)[1].strip() or "default"
WITH_PROBES = bool(PROBE_SEL)


def say(s):
    if not QUIET:
        print(TAG + s, flush=True)


def registry():
    rows = []
    if not PROBE_REG or not os.path.exists(PROBE_REG):
        return rows
    with open(PROBE_REG, encoding="utf-8") as f:
        for ln in f:
            ln = ln.rstrip("\n")
            if not ln.strip() or ln.lstrip().startswith("#"):
                continue
            cols = [c.strip() for c in ln.split("\t")]
            if len(cols) < 2 or not cols[1]:
                continue
            cols += [""] * (6 - len(cols))
            rows.append({"id": cols[0], "file": cols[1], "what": cols[2], "covers": cols[3],
                         "default": cols[PROBE_DEFAULT_COL] in ("1", "yes", "y", "true"),
                         "files": cols[5]})
    return rows


def pick_probes():
    rows = registry()
    if not PROBE_SEL:
        return []
    if PROBE_SEL == "default":
        return [r for r in rows if r["default"]]
    if PROBE_SEL == "all":
        return rows
    want = [x.strip() for x in PROBE_SEL.replace("\n", ",").split(",") if x.strip()]
    out = []
    for w in want:
        hit = [r for r in rows if w in (r["id"], r["file"], r["file"][:-3])]
        if hit:
            out.extend(hit)
        else:
            out.append({"id": w, "file": w if w.endswith(".js") else w + ".js",
                        "what": "(没登记，按文件名跑)", "covers": "", "default": False, "files": ""})
    return out


def git_out(args):
    try:
        r = subprocess.run(["git"] + args, cwd=ROOT, capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=60, creationflags=NO_WIN)
        return (r.stdout or "") if r.returncode == 0 else ""
    except Exception:
        return ""


def changed_paths():
    # 提交钩子里只看已暂存的（快且准）；手动跑 --changed 时退回工作区改动
    out = git_out(["diff", "--cached", "--name-only", "--diff-filter=ACMR"])
    if not out.strip():
        out = git_out(["diff", "--name-only", "HEAD"]) + "\n" + git_out(["ls-files", "--others", "--exclude-standard"])
    seen, keep = set(), []
    for ln in out.splitlines():
        p = ln.strip().replace("\\", "/")
        if not p or p in seen:
            continue
        seen.add(p)
        keep.append(p)
    return keep


def glob_hit(g, p):
    g = (g or "").strip()
    if not g:
        return False
    if g.endswith("*"):
        return p.startswith(g[:-1])
    if g.endswith("/"):
        return p.startswith(g)
    return p == g


def probes_for(paths):
    return [r for r in registry() if any(glob_hit(g, p) for g in r["files"].split() for p in paths)]


def node_bin():
    """找 node：NODE_BIN 环境变量 → PATH 里的 node / node.exe → 配置里的 nodeCandidates。
    不写死任何盘符路径：换机器只改 kit.config.json 的 nodeCandidates。"""
    cands = [os.environ.get("NODE_BIN"), "node", "node.exe"]
    cands += list(CFG.get("nodeCandidates") or [])
    for c in cands:
        if not c:
            continue
        exe = shutil.which(c) or c
        try:
            r = subprocess.run([exe, "-v"], capture_output=True, text=True, timeout=20, creationflags=NO_WIN)
            if r.returncode == 0:
                return exe
        except Exception:
            continue
    return None


def probe_argv(node, path):
    """探针执行器：默认 node <file>；kit.config.json 里配 probeCommand 可换解释器或加参数。
    模板里 {node} {python} {file} 会被替换，路径按空格切分（带空格的路径请自己加引号）。"""
    if not PROBE_CMD:
        return [node, path]
    cmd = (PROBE_CMD.replace("{node}", node or "node")
           .replace("{python}", sys.executable or "python")
           .replace("{file}", path))
    parts = []
    for p in shlex.split(cmd, posix=False):
        parts.append(p.strip('"').strip("'"))
    return parts or [node, path]


def collect():
    files, seen = [], set()
    for pat in SYNTAX_GLOBS:
        for p in sorted(glob.glob(os.path.join(ROOT, pat), recursive=True)):
            if not os.path.isfile(p) or p in seen:
                continue
            seen.add(p)
            files.append(p)
    return files


SCRIPT_RE = re.compile(r"<script\b([^>]*)>(.*?)</script>", re.S | re.I)


def check_inline_builtin(node, idx_path):
    """内置解析：抽出每个无 src 的 <script> 体，落临时文件后 node --check。
    先按 CommonJS 试，失败再按 ESM 试——老页面是脚本，新页面可能带 import。"""
    try:
        with open(idx_path, encoding="utf-8", errors="replace") as f:
            src = f.read()
    except Exception as e:
        return ["读不到内联页面 %s：%s" % (os.path.relpath(idx_path, ROOT), e)], 0, 0
    blocks = []
    for m in SCRIPT_RE.finditer(src):
        attrs = (m.group(1) or "").lower()
        if "src=" in attrs:
            continue
        tm = re.search(r"type\s*=\s*[\"']([^\"']+)[\"']", attrs)
        if tm and ("javascript" not in tm.group(1) and "module" not in tm.group(1)):
            continue
        body = m.group(2).strip()
        if len(body) < 8:
            continue
        blocks.append(body)
    fails = []
    for i, body in enumerate(blocks):
        good, last = False, ""
        for ext in (".js", ".mjs"):
            fd, tmp = tempfile.mkstemp(suffix=ext, dir=TMPDIR)
            os.close(fd)
            try:
                with open(tmp, "w", encoding="utf-8") as f:
                    f.write(body)
                r = subprocess.run([node, "--check", tmp], capture_output=True, text=True,
                                   encoding="utf-8", errors="replace", timeout=60, creationflags=NO_WIN)
                if r.returncode == 0:
                    good = True
                    break
                tail = [x for x in (r.stderr or "").strip().splitlines() if x.strip()]
                last = tail[-1][:140] if tail else ""
            except Exception as e:
                last = str(e)[:140]
            finally:
                try:
                    os.unlink(tmp)
                except Exception:
                    pass
        if not good:
            fails.append("内联脚本第 %d 段解析失败：%s" % (i + 1, last))
    return fails, len(blocks), len(blocks) - len(fails)


def check_inline(node, INLINE=None):
    if INLINE is None:
        INLINE = INLINE_LIST[0] if INLINE_LIST else None
    if not INLINE or not INLINE.get("file"):
        return [], 0
    idx = os.path.join(ROOT, INLINE["file"])
    if not os.path.exists(idx):
        return ["内联页面不存在：%s" % INLINE["file"]], 0
    parser = (INLINE.get("parser") or "").strip()
    if parser and os.path.exists(os.path.join(ROOT, parser)):
        r = subprocess.run([node, os.path.join(ROOT, parser), idx], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=120, creationflags=NO_WIN)
        tail = (r.stdout or "").strip().splitlines()
        bad = 0
        for ln in tail:
            if ln.startswith("scripts=") and "bad=" in ln:
                try:
                    bad = int(ln.rsplit("bad=", 1)[1])
                except Exception:
                    bad = 0
        fails = []
        if bad or r.returncode != 0:
            fails.append("内联脚本 %d 段解析失败" % (bad or -1))
            for ln in tail[:4]:
                fails.append("  " + ln[:160])
        say("内联脚本（外挂解析器）：%s" % (tail[-1] if tail else "(无输出)"))
        return fails, 1
    fails, total, good = check_inline_builtin(node, idx)
    say("内联脚本：scripts=%d ok=%d bad=%d" % (total, good, total - good))
    return fails, total


def main():
    node = node_bin()
    if not node:
        print(TAG + "verify FAIL: 找不到 node（可用 NODE_BIN=... 指定）", flush=True)
        return 1
    fails = []
    chpaths = []
    if CHANGED:
        chpaths = changed_paths()
        if not chpaths:
            print(TAG + "changed: 没有改动，跳过", flush=True)
            return 0
        files = [os.path.join(ROOT, p) for p in chpaths
                 if p.endswith((".js", ".mjs")) and os.path.exists(os.path.join(ROOT, p))]
        for p in [x for x in chpaths if x.endswith(".py") and os.path.exists(os.path.join(ROOT, x))]:
            try:
                r = subprocess.run([sys.executable, "-m", "py_compile", os.path.join(ROOT, p)],
                                   capture_output=True, text=True, encoding="utf-8", errors="replace",
                                   timeout=90, creationflags=NO_WIN)
                if r.returncode != 0:
                    tail = (r.stderr or "").strip().splitlines()
                    fails.append("%s: %s" % (p, tail[-1][:180] if tail else "py_compile 失败"))
            except Exception as e:
                fails.append("%s: %s" % (p, e))
        say("本次改动：%d 个文件（代码 %d）" % (len(chpaths), len(files)))
    else:
        files = collect()
    if not files:
        say("syntaxGlobs 没有匹配到文件（检查 kit.config.json）")
    for p in files:
        try:
            r = subprocess.run([node, "--check", p], capture_output=True, text=True,
                               encoding="utf-8", errors="replace", timeout=60, creationflags=NO_WIN)
        except Exception as e:
            fails.append("%s: %s" % (os.path.relpath(p, ROOT), e))
            continue
        if r.returncode != 0:
            first = [x for x in (r.stderr or "").strip().splitlines() if x.strip()][:2]
            fails.append("%s: %s" % (os.path.relpath(p, ROOT), " ".join(first)[:200]))
    say("语法：%d 个文件 · %d 个失败" % (len(files), len(fails)))

    inline_fails, inline_total = [], 0
    for _t in INLINE_LIST:
        _f, _n = check_inline(node, _t)
        inline_fails.extend(_f)
        inline_total += _n
    fails.extend(inline_fails)

    probe_ok = 0
    if WITH_PROBES or CHANGED:
        picked = pick_probes()
        if CHANGED:
            hits = probes_for(chpaths)
            picked = [r for r in hits if r["default"]] or hits
            if len(hits) > len(picked):
                say("（另有 %d 个非默认探针也覆盖这些文件，提交时不跑；要全跑用 --probes=all）" % (len(hits) - len(picked)))
        if PROBE_SEL not in ("default", "all") and picked:
            say("点名的探针：%s" % ", ".join(x["id"] for x in picked))
        for pr in picked:
            name = pr["file"]
            path = os.path.join(ROOT, CFG.get("probeDir", ".probe"), name)
            tag = "%s（%s）" % (pr["id"], pr["what"]) if pr["what"] else pr["id"]
            if not os.path.exists(path):
                fails.append("%s 文件不存在：%s" % (pr["id"], os.path.relpath(path, ROOT)))
                continue
            try:
                r = subprocess.run(probe_argv(node, path), capture_output=True, text=True,
                                   encoding="utf-8", errors="replace", timeout=240, cwd=ROOT,
                                   creationflags=NO_WIN)
            except subprocess.TimeoutExpired:
                fails.append("%s 超时（%s）" % (pr["id"], name))
                continue
            out = (r.stdout or "") + (r.stderr or "")
            if "FATAL" in out or r.returncode != 0:
                first = out.strip().splitlines()[0][:160] if out.strip() else "no output"
                fails.append("%s 挂了：%s" % (pr["id"], first))
                continue
            mres = re.findall(r"RESULT (\{.*\})", out)
            verdict = None
            if mres:
                try:
                    verdict = json.loads(mres[-1]).get("ok")
                except Exception:
                    verdict = None
            if verdict is False:
                fails.append("%s 断言失败（探针自己报了 ok=false）" % pr["id"])
                continue
            if verdict is True:
                probe_ok += 1
                say("探针 %s ok" % tag)
                continue
            if "errs=[]" in out:
                probe_ok += 1
                say("探针 %s ok" % tag)
            elif "errs=" in out:
                fails.append("%s 页面有 JS 报错（%s）" % (pr["id"], name))
            else:
                probe_ok += 1
                say("探针 %s 跑完（没 errs 字段，按退出码判定）" % tag)

    if fails:
        print(TAG + "verify FAIL（%d 项）" % len(fails), flush=True)
        for f in fails[:12]:
            print(TAG + "  - " + f, flush=True)
        return 1
    if CHANGED:
        print(TAG + "verify ok: 改动 %d 个文件通过（探针 %d 个）"
              % (len(files) + len([x for x in chpaths if x.endswith(".py")]), probe_ok), flush=True)
        return 0
    tail_probe = ""
    if WITH_PROBES:
        tail_probe = "，%d 个探针通过（登记表 %d 条）" % (probe_ok, len(registry()))
    tail_inline = "，内联脚本 %d 段" % inline_total if inline_total else ""
    print(TAG + "verify ok: %d 个文件语法通过%s%s" % (len(files), tail_inline, tail_probe), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
