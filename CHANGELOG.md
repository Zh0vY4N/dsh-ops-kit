# 变更记录

## 0.1.2

- `package.json` 增加 `repository` / `homepage` / `bugs`，指向 GitHub 仓库；npm 页面右上角出现仓库入口。
- README 重写：压缩口语化表达与重复段落，删除「三张表」外散落的过渡语；表格、命令、配置键内容不变。
- README 新增「安装」一节：插件面板/`dsh plugin add`、skill 同步、npm 内嵌三条命令；原「装上」改名为「内嵌进已有仓库（五步）」。

## 0.1.1

- README 只写使用者需要的内容：删掉「脱敏清单」与「改名与发布」两段（维护者的事），改到 `docs/MAINTAINERS.md`；修正自检项数（13 → 14）；目录树补齐 `gate.bat` / `rename-package.mjs` / `MAINTAINERS.md`。
- 新增 `docs/MAINTAINERS.md`：脱敏清单、改名四处联动、发布链路与 E403/E409/E404 对照表、发新版步骤。

# CHANGELOG

## 0.1.0 — 2026-11-29

首个可发布版本。三种用法共用同一份代码：

- **skill**：`SKILL.md` 交给 agent 加载，提供记忆分层、做梦整理、发版闸门、分工纪律。
- **CLI**：`bin/dream.mjs`（daily / weekly / card / after-deploy / status）、`bin/verify.py`（node --check + 内联脚本解析 + 探针契约）。
- **dsh 插件包**：`dsh/index.js` + `cordis.patch.yml`，注册 `kit_dream` / `kit_verify` 两个工具。

一切路径来自 `kit.config.json`，不写死项目名、盘符或业务字段；缺配置时两个脚本非 0 退出且不写文件。

自检：`npm run selfcheck`（14 项，Node 实现，Windows cmd/PowerShell 可直接跑；`npm run selfcheck:bash` 是 bash 等价版）、`npm run test:plugin`（14 项）。
同步副本：`npm run sync` / `npm run sync:check`（Node 实现，不再要求 bash）。