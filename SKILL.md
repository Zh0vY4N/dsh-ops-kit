---
name: dsh-ops-kit
description: 长跑 agent 的运维骨架——记忆分层（事实卡 + 症状索引 + 别倒退清单）、做梦整理（daily/weekly/card/after-deploy）、发版静态闸门，以及指挥部/子会话的分工与汇报纪律。当对话已经被压缩到记不清以前修过什么、当改完要上线但没人验、当要派子会话干脏活又怕它乱改时用这套。
---

# dsh-ops-kit

一套可复制的运维骨架。三个能力 + 两套纪律。不装依赖，不改你的业务代码。

实测（一次真实长会话）：4,528 次调用维持 **98.0%** 缓存命中，25 次压缩把 193 K 原文压到 2.9 K 摘要且仍可按条号回查；坏构建 **5.6 秒**拦在本地。数字随项目规模变，机制不变。

## 用之前先认准这一条（防误认，最重要）

这套骨架和多数项目**自带的** dream / verify / pre-commit 长得几乎一样——同名脚本、同样打 `verify ok`。混用会导致「闸门看着绿，其实目标仓库根本没验」。所以：

1. **看前缀认工具。** 本 kit 的所有输出都以 `[kit]` 开头（`[kit] 结论：…`、`[kit] verify ok: …`）。看到没有 `[kit]` 的绿，跑的是目标仓库自己的闸门，与本 kit 无关。
2. **目标仓库已有自己的闸门时，这套只作参考。** 不要并行跑两套、不要拿本 kit 的绿当发版依据；先决定哪一套是唯一权威，再删掉另一套的调用点。
3. **没有 `kit.config.json` 时两个脚本立刻非 0 退出，不写任何文件。** 误敲 `node dream.mjs` / `python verify.py` 只会得到 `[kit] 找不到 kit.config.json`，改不动东西。
4. **改完本 kit 自身，跑 `node scripts/selfcheck.mjs`**（语法 + 样例配置 + 无盘符路径 + 夹具 daily/verify + 0 条防呆 + 无配置不写文件 + 实例配置被 gitignore + 插件自测 + 包名四处一致 + 发布必需文件 + 副本一致，14 项断言）。它才是这套东西自己的闸门；Windows 的 cmd / PowerShell 也能直接跑（bash 版 selfcheck.sh 等价）。
5. **默认 dry-run，写文件要当轮授权。** 所有 `--apply`（推进水位、写卡、写周报、写状态卡）都算写业务仓库的文件；用户这一轮没说「写/落卡/跑一次日结并应用」，就只跑 dry-run，把结论摆出来等他点。
6. **装不装由用户决定。** 不自己把本目录复制进全局 skills 目录、不自己 `install_bundle`、不自己 `npm publish`。要同步副本用 `node scripts/sync-skill.mjs`（带 `--check` 比对），要发布由用户点头并改好 `docs/PLUGIN.md` 里那四处名字。

什么时候该用：

- 你已经想不起来「上次那个现象修过没有」——查 lessons / guardrails，别通读文档。
- 会话被压缩后丢了口径，同一个坑已经踩过两次。
- 改完准备发布，但没有一个「不绿不许发」的闸门。
- 有一堆需要翻十几个文件的脏活，扔给子会话去干，你只想要结论。

## 目录约定

```
<kit>/
  SKILL.md                  本文件（skill 形态的唯一入口）
  kit.config.json           路径与阈值（从 kit.config.example.json 复制；本地实例配置不进 git）
  bin/dream.mjs             daily / weekly / card / after-deploy / status
  bin/verify.py             静态闸门：node --check + 内联脚本 + 探针断言
  docs/SKILLS.md            可以直接贴进 AGENTS.md 的片段
  docs/PLUGIN.md            同一份目录当 dsh bundle 用的说明（装/不装、发布前改哪四处）
  package.json              bundle 清单：dsh.bundle.patch 指向 cordis.patch.yml
  cordis.patch.yml          一行 insert，把本包注册成一个 Host 插件
  dsh/index.js              apply(ctx) 里注册 kit_dream / kit_verify 两个工具（只转发到 bin/）
  locale/*.json, icon.svg   插件面板的标题/描述与图标
  scripts/selfcheck.mjs     14 项自检（bash 版 selfcheck.sh 等价）；scripts/test-plugin.mjs 假 ctx 验插件形态；scripts/sync-skill.mjs 同步/比对副本（sync-skill.sh 等价）
```

目标仓库里它假设存在这些文件（名字都能在 config 里改，缺了脚本只报 WARN 不崩）：

| 概念 | 默认路径 | 作用 |
|---|---|---|
| 改动记录 | docs/changelog.md | 带条号的流水账，一切的锚点 |
| 事实卡 | docs/lessons.md | 已修的问题 + 已废止口径 |
| 别倒退清单 | docs/guardrails.md | 红线与坑，改前必读 |
| 症状索引 | docs/INDEX.md | 什么症状读哪个文件 |
| 会话交接 | docs/handoff.md | 上一轮干到哪、下一步干什么 |
| 探针登记 | probes.tsv | 探针名 → 覆盖文件 → 说明 |
| 日志 | docs/dream-logs/ | 日结与周报，按天数滚动 |

写法不一样不用改代码，只改配置：`patterns.*`（段名 / 事实卡正则 / 额外条目正则，条目正则要带命名分组 no 与 title）、`inlineHtml`（可写数组，多页面各查一遍）、`probeCommand`（探针执行器，支持 {node} {python} {file}）、`status.fields` 与 `status.buildKeys/deployKeys`（心跳与版本字段名）。另外解析到 0 条改动时会 WARN，不会静默当「今天没事」。

## 每天跑什么

```bash
node bin/dream.mjs --daily            # 先看（dry-run）
node bin/dream.mjs --daily --apply    # 再写
```bash

它会做：把今天新增的改动记录摘成候选事实卡（没卡的条目列出来）、检查 lessons 有没有超行数告警、检查 guardrails 的条目数、扫代码里还在不在用「已废止口径」（豁免段里的跳过）、滚动过期日志、更新现状卡片。同一天第二次跑会直接跳过——因为水位没动。

## 发版前跑什么

```bash
python bin/verify.py            # 静态闸门，非 0 就别说发版
python bin/verify.py --probes   # 加跑探针
node bin/dream.mjs --after-deploy   # 发布后再花 2 秒体检登记
```bash

verify 做三件事：对 config 里的 syntaxGlobs 跑 node --check；把 HTML 里的内联 script 抠出来逐个解析（src= 的外链跳过）；跑探针并要求每个探针打印一行 RESULT {"ok":true,...}。

after-deploy 核对：新模块（config 里 moduleRegistry 的 pattern）有没有在每个登记点登记、会话交接是不是今天的、症状索引要不要加行、探针登记表里有没有漏登记的探针。

## 写卡怎么写

```bash
node bin/dream.mjs --card \
  --symptom="用户看到的现象，写他原话" \
  --cause="根因，写到能定位到文件/行" \
  --fix="改了什么，怎么验的" \
  --lesson="下次怎么提前发现" \
  --apply
```bash

一张卡必须有四段，缺一段就不算卡——「现象」给后来的人搜，「根因」给修的人信，「修法」给回滚的人看，「教训」给未来的自己。卡号由脚本按 lessons 里已有的 A 编号顺延。

## 绝不许做什么

- **不改用户的业务文件。** 这套东西只读业务文件、只写记忆类文件（lessons / 日志 / 水位 / 交接）。任何「顺手修一下业务代码」都是越界。
- **不代替人做决定。** 要不要发版、要不要退役一条旧口径、要不要接这个需求——脚本只给证据和推荐，决定权是人。
- **不 commit / 不 push。** 除非人明确要求。
- **不把密钥、身份字段、真实夹具写进这套目录。** 开源前按 README 末尾的脱敏清单逐条处理。
- **不擅自扩范围。** 发现 brief 和现实冲突，先记录再降级处理，不许顺手把「看着也不对」的东西一起改。

## 分工纪律

指挥部（派活的）与子会话（干活的）两套纪律、汇报四段模板，见 docs/SKILLS.md。派活不带这五段，就别怪子会话跑偏：目标 / 边界文件 / 禁止 / 验收 / 回报格式。

## 扩展位

原始版本还有四块没进来，需要时按同样形状加：按关键词在文档里检索（占位：读 lessons 与改动记录做全文搜索，输出 文件:行 + 摘要）、卡退役（把一条卡标为已废止并写进「已废止口径」段）、线上版本对比（拉线上 build.json 与本地常量比）、采集心跳自检（读状态文件逐段断言 ok≠false）。