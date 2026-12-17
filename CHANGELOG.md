# 变更记录

## 0.3.0

- 一个目标按任务类型自动拆解。结合复杂度、材料长度和返工证据挑选模型。工作会话传递上一步结果和来源，最后由另一执行环境独立复核。
- 启用项目记忆后，双方核对明确的原文规则，按主题去重、回查、更正、停用。重开队列后可跨模型取回当前版本。
- 独立协作支持 Codex 订阅与 DeepSeek 官方账号分开计量。DeepSeek 充值余额需显式启用并确认，限制本机总预算、余额底线与费率有效期。保留原共用订阅模式，无付费回退。
- 新增本地互动示例、插件 `kit_plan` 和命令行 `--plan`。只预览分工时无需登录。补充规划、记忆、消费拦截和插件回归。

## 0.2.0

- 新增本机任务面板，支持指令输入、流程图、暂停和恢复、返工、步骤证据及用量明细。默认使用云白布局和本地模拟。
- 新增 SQLite 队列、按步骤选择材料、输入与次数预算。回执未知时阻止自动重派。运行 `node scripts/demo.mjs` 可以复现实验的第 87 步退出、第 88 步续跑和额度耗尽停派。
- 可选 Codex 与 DSH 的独立只读文本会话，共用已核验的订阅。不会自动切换到付费 API。
- 保留原有记忆整理与发版检查工具。面板单独启动，需要 Node.js 24。重新编写 Skill、插件介绍和入门文档，增加公开清单、隐私扫描、打包和独立安装测试。

## 0.1.3

- README 新增「安装」一节：插件面板/`dsh plugin add`、skill 同步、npm 内嵌三条命令；原「装上」改名为「内嵌进已有仓库（五步）」。
- README「实测」按三个能力分条（上下文与成本控制 / 并行任务编排 / 工程化交付链），每条一句话带数字，并写明派发后不阻塞本地工作；SKILL.md 同步列出三个能力。
- CHANGELOG 结构修正：0.1.2 只留仓库元信息一项。

## 0.1.2

- `package.json` 增加 `repository` / `homepage` / `bugs`，指向 GitHub 仓库；npm 页面右上角出现仓库入口。
- README 重写：压缩口语化表达与重复段落，删除「三张表」外散落的过渡语；表格、命令、配置键内容不变。
- README 新增「安装」一节：插件面板/`dsh plugin add`、skill 同步、npm 内嵌三条命令；原「装上」改名为「内嵌进已有仓库（五步）」。
- 「实测」按三个能力分条（上下文与成本控制 / 并行任务编排 / 工程化交付链），每条一句话带数字；SKILL.md 同步列出三个能力。

## 0.1.1

- README 只写使用者需要的内容：删掉「脱敏清单」与「改名与发布」两段（维护者的事），改到 `docs/MAINTAINERS.md`；修正自检项数（13 → 14）；目录树补齐 `gate.bat` / `rename-package.mjs` / `MAINTAINERS.md`。
- 新增 `docs/MAINTAINERS.md`：脱敏清单、改名四处联动、发布链路与 E403/E409/E404 对照表、发新版步骤。

## 0.1.0 — 2026-11-29

首个可发布版本。三种用法共用同一份代码：

- **skill**：`SKILL.md` 交给 agent 加载，提供记忆分层、做梦整理、发版闸门、分工纪律。
- **CLI**：`bin/dream.mjs`（daily / weekly / card / after-deploy / status）、`bin/verify.py`（node --check + 内联脚本解析 + 探针契约）。
- **dsh 插件包**：`dsh/index.js` + `cordis.patch.yml`，注册 `kit_dream` / `kit_verify` 两个工具。

一切路径来自 `kit.config.json`，不写死项目名、盘符或业务字段；缺配置时两个脚本非 0 退出且不写文件。

自检：`npm run selfcheck`（14 项，Node 实现，Windows cmd/PowerShell 可直接跑；`npm run selfcheck:bash` 是 bash 等价版）、`npm run test:plugin`（14 项）。
同步副本：`npm run sync` / `npm run sync:check`（Node 实现，不再要求 bash）。
