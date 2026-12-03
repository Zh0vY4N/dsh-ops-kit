# dsh-ops-kit

长跑 agent 的运维骨架：记忆分层、定期整理、发版闸门、任务卡分工。零依赖（Node 18+ / Python 3.8+），拷贝即用。

## 它解决什么

- **长会话被压缩后记忆丢失。** 踩过的坑落成事实卡（--card），每天把新改动摘成卡（--daily），按症状查索引而不是整读文档。
- **改完就上线，中间没有闸门。** verify.py 做静态校验（node --check + 内联脚本解析 + 探针断言），失败非 0 退出，发布脚本接在其后；--after-deploy 再核对登记点与文档是否同步。
- **脏活撑爆主上下文。** 需要翻十几个文件的工作写成任务卡加五段 brief 交子会话，主会话只收结论。
- **分工没有纪律就会变成互相认可。** 骨架自带指挥部与子会话两套纪律、汇报四段模板（docs/SKILLS.md）。

## 实测

一次 4,528 次调用的长会话：

- **上下文与成本控制**：prompt 缓存命中 98.0%（累计输入 6.54 亿 tok）；25 次分层压缩把 193 K 原文压到 2.9 K 摘要（1/67），压缩块全部回本、净省 3.25 B tok，压完仍可按条号回查原文。
- **并行任务编排**：单轮并行下发 4–5 张带验收标准的任务卡，派发后不阻塞本地工作，串行耗时由「五件事相加」变为「最慢一件的时间」。
- **工程化交付链**：语法校验 + 按改动文件挑探针回归 + 线上版本一致性核对，坏构建 5.6 秒拦在本地。

同一机制在编写本 kit 的会话复现：251 次请求、命中 97.6%、11 次折叠净省 41.7 M tok（`acp_cache` 台账可查）。数字随项目规模变化，机制不变。

## 安装

三种用法，按需选一种。三者共用同一份 `bin/`，功能一致。

### 方式一：作为 dsh 插件（推荐）

```bash
dsh plugin --profile desktop add @zh0vy4n/dsh-ops-kit
```

或在 DSH 插件面板（设置 → 插件 → 安装）粘贴包名 `@zh0vy4n/dsh-ops-kit`，面板路径会一并完成装包、选 bundle 与激活。

装完**重开会话**，工具列表出现 `kit_dream` / `kit_verify`，两个工具常驻模型视野，无需手动调用脚本。`--profile` 换成你自己的 profile 名（桌面版默认 `desktop`）。

### 方式二：作为 skill

```bash
git clone https://github.com/Zh0vY4N/dsh-ops-kit.git
node dsh-ops-kit/scripts/sync-skill.mjs <目标 skills 目录>
# 工作区级：<你的仓库>/.claude/skills/dsh-ops-kit
# 全局级：  ~/.dsh/skills/dsh-ops-kit
```

模型按 `SKILL.md` 的 description 判断何时加载；脚本仍需手动运行。**装完重开会话**——skills 目录在会话启动时确定。

### 方式三：作为脚本骨架内嵌进你的仓库

```bash
npm i @zh0vy4n/dsh-ops-kit
# 或直接把包内 bin/ scripts/ docs/ 拷进目标仓库的 tools/ 下
```

适合希望跟着项目走、随仓库一起提交的场景。下一步见「内嵌进已有仓库」。

三种形态共用 `bin/` 与 `SKILL.md`，无第二份实现。本目录默认不自装、不发布，装不装由使用者决定；插件形态的细节见 `docs/PLUGIN.md`。

## 表 1 · 症状 → 读哪个文件

| 你在干什么 | 只读这里 | 不要读 |
|---|---|---|
| 用户报一个现象，怀疑以前修过 | lessons 里按症状关键词搜；搜不到再用条号查改动记录 | 改动记录全文 |
| 改名字 / 改口径 / 改标签规则 | lessons 的「已废止口径」段 | 历史讨论 |
| 怕踩已知的坑 | guardrails（别倒退清单） | 改动记录 |
| 不知道某个文档该不该读 | index（症状索引 + 体积） | 整个 docs |
| 接手别人干到一半的活 | handoff 的「当前状态」段 | 做梦日志 |
| 上周做了什么 | logDir 下最新的周报 | 逐条翻日志 |

## 表 2 · 一条纪律 → 哪条脚本

| 纪律 | 由谁保证 | 违规时的输出 |
|---|---|---|
| 发版前必须静态校验 | `bin/verify.py` | verify FAIL（n 项），退出码非 0 |
| 发版后体检 | `bin/dream.mjs --after-deploy` | WARN 模块名：某登记点没登记 |
| 新踩的坑落成卡 | `bin/dream.mjs --card` | 日结：N 条新改动还没摘成事实卡 |
| 每天整理一次 | `bin/dream.mjs --daily` | 当天第二次跑直接跳过（水位与日志都不动） |
| 周总账与归档建议 | `bin/dream.mjs --weekly` | 索引体积漂移、卡条号在改动记录里找不到 |
| 旧口径不许回流 | lessons 的「已废止口径」+ --daily | WARN 文件:行 仍在使用旧口径 |
| 探针必须登记 | --after-deploy 的登记核对 | WARN 这些探针还没登记 |
| 日志不许无限长 | --daily 的日志滚动 | 删除 n 个过期日志（需 --apply 才真删） |

## 表 3 · 常用命令

```bash
node bin/dream.mjs --daily                                  # 今天该干什么（dry-run，不改文件）
node bin/dream.mjs --daily --apply                          # 落盘：水位、日志、现状卡片
node bin/dream.mjs --card --symptom="现象" --cause="根因" --fix="修法" --lesson="教训" --apply
node bin/dream.mjs --weekly --apply                         # 周报写入 logDir/周报-日期.md
python bin/verify.py                                        # 发版闸门（--probes 追加探针）
node scripts/selfcheck.mjs                                  # 本 kit 自检：14 项断言
node scripts/test-plugin.mjs                                # 假 ctx 验证插件形态并跑夹具
node scripts/sync-skill.mjs --check                         # skills 副本与本源是否一致
```

Windows 上双击 `check.bat` 等同于自检（自动查找 node，不依赖 PATH）；`gate.bat <项目目录>` 是发版闸门。两个脚本均为纯 ASCII，不依赖 bash、tail 或 PowerShell 执行策略。只依赖 node；输出 `结论：selfcheck 全绿` 即全套可用，`SKIP` 表示该项夹具或副本不在本机，不算失败。

## 目录约定

```
dsh-ops-kit/
  SKILL.md                    可被 skill 工具加载的说明书
  kit.config.example.json     复制成 kit.config.json 后改路径
  bin/dream.mjs               记忆整理：daily / weekly / card / after-deploy / status
  bin/verify.py               静态闸门：node --check + 内联脚本 + 探针断言
  check.bat                   自检入口（自动查找 node）
  gate.bat                    发版闸门入口（调用 bin/verify.py）
  scripts/selfcheck.mjs       本 kit 自检（14 项；selfcheck.sh 为 bash 等价版）
  scripts/test-plugin.mjs     插件形态自测：假 ctx 加载 dsh/index.js
  scripts/sync-skill.mjs      同步/比对 skills 副本（只拷白名单；sync-skill.sh 为 bash 等价版）
  scripts/rename-package.mjs  统一四处包名的改名脚本
  package.json                bundle 清单（dsh.bundle.patch）与 npm 元信息
  cordis.patch.yml            dsh 据此把本包注册为 Host 插件
  dsh/index.js                插件入口：apply(ctx) 注册 kit_dream / kit_verify
  docs/PLUGIN.md              双形态说明与发布前检查
  docs/SKILLS.md              可贴进 AGENTS.md 的片段（路由表 / 纪律 / 汇报四段 / 指挥部 / 子会话）
  docs/MAINTAINERS.md         维护者手册（使用者不必读）
```

两个脚本不含绝对路径与业务名词：路径全部取自 `kit.config.json`，缺省时回落到通用默认值（如 `docs/changelog.md`）。标题写法、探针解释器、心跳字段均可配置。

## 内嵌进已有仓库（五步）

1. 整个目录拷进目标仓库（建议放 `tools/` 或 `工具/`，不要放进会被发布的静态目录）。
2. `cp kit.config.example.json kit.config.json`，按目标仓库修改路径。
3. 跑 `node bin/dream.mjs --daily`，首次为 dry-run，只输出结论。
4. 把 `docs/SKILLS.md` 的片段贴进目标仓库 AGENTS.md（路由表 + 三条纪律 + 汇报四段）。
5. 若要作为 skill 加载：将 `SKILL.md` 与 `bin/` 放入 skills 目录（工作区级 `<仓库>/.claude/skills/<名字>/`，全局级 `~/.dsh/skills/<名字>/`），frontmatter 的 name 即 skill 名。**装完需重开会话**——skill 目录在会话启动时确定。

## 换写法不改代码（配置键）

| 配置键 | 作用 | 缺省 |
|---|---|---|
| `patterns.retired` / `patterns.exempt` | lessons 中「已废止口径」「冲突检测豁免」两个段名 | 即这两个名字 |
| `patterns.card` / `cardNo` / `cardState` | 事实卡标题、条号行、状态行正则 | `### A1 · 标题` / `- 条号：…` / `- 状态：…` |
| `patterns.entry` | 额外条目正则，需含命名分组 `no` 与 `title` | 空（内置识别 5 种写法） |
| `inlineHtml` | 待检查的内联脚本页面，可写数组 | 不检查 |
| `probeCommand` | 探针执行器模板，支持 `{node}` `{python}` `{file}` | `{node} {file}` |
| `status.fields` | 心跳字段名 beat/ok/count/msg | 同名 |
| `status.buildKeys` / `deployKeys` | 版本号、发布地址、时间的键名（按序取首个存在项） | `d\|version`、`url`、`t\|time` |

防呆：改动记录一条都解析不出时，--daily 直接 WARN「解析到 0 条」，不静默当作「今天没事」。

## 已知边界

- 不判断改动该不该发：闸门只验语法、断言与登记，业务正确性由人负责。
- 不装依赖、不做构建：两个脚本零依赖。
- 不自动改文档：只提示「该写卡了 / 该更新交接了 / 该归档了」。
- 关键词检索、卡退役、线上版本对比、心跳自检属特定业务能力，未包含在本版（扩展位见 `docs/SKILLS.md`）。
- 唯一环境假设：`verify.py --changed` 依赖 git 判断改动文件；非 git 仓库改用全量或 `--probes=a,b`。

## 维护者文档

`docs/MAINTAINERS.md`（脱敏清单、改名、发布链路与报错对照）、`docs/PLUGIN.md`、`CHANGELOG.md`。