# 在 DSH 里用插件，在浏览器里看任务

同一份安装包里有 DSH 插件、Skill 和本机工作台。三种入口可以独立使用。

| 想做什么 | 从哪里开始 | 环境 |
| --- | --- | --- |
| 给任务设上限、跟踪进度、查看恢复点 | 在包根目录执行 `node panel/serve.mjs` | Node.js 24+ |
| 让 DSH 预览分工、整理日结、执行检查 | 加载 `cordis.patch.yml` 声明的 bundle | 支持该插件接口的 DSH 与 Node.js 20+ |
| 让智能体按项目约定工作 | 把 `SKILL.md` 及其配套脚本同步到目标 Skill 目录 | 同步需 Node.js 20+ |

## 一键打开指挥部

Windows 下载项目并解压，双击 **open-panel.bat**。已装插件的交互式 DSH，在命令菜单选择 **/ops · 打开指挥部**。选中后直接打开本机浏览器，重复使用会返回同一面板；用 `/ops stop` 停止。插件只在命令服务可用的宿主注册此命令，无需模型参与。菜单里没有该命令时请用下面的终端入口，避免将命令发送给模型。

使用 Node.js 24+。从源码运行 `node scripts/panel.mjs --open`。浏览器未唤起时使用回显的地址。端口被占用时不会跳转到未知程序。远程主机或无桌面环境请在运行面板的本机打开。插件卸载或宿主关闭会终止它打开的面板。

一键入口始终离线。点「模型与额度」查看接入步骤。需要调用真实模型时，先停止一键面板，按 [说明](DEEPSEEK.md) 配置专用账号和预算，再启动常规服务。

## 命令行启动

从源码执行 `npm run panel`。通过 npm 在当前项目安装本包后，可用 `npx --no-install dsh-ops-kit`。浏览器打开 [本机工作台](http://127.0.0.1:8799/)。默认离线模拟，无须登录。面板默认把任务状态保存在用户目录下的 `.dsh-ops-kit/panel`，也可通过 `DSH_OPS_DATA` 指向软件目录外独立的绝对路径。使用 `PANEL_PORT` 更换端口，按 `Ctrl+C` 停止。

注册插件不会启动面板，关闭面板不影响三个插件工具。需要真实会话时先阅读 [README](../README.md) 中的订阅条件，再在单次启动环境中显式设置 `DSH_OPS_SUBSCRIPTION=1`。这个开关不保证订阅可用。

## 加载 DSH 插件

在支持本地 bundle 的 DSH 环境里，按宿主提供的插件管理方式安装。桌面版使用其内置的插件管理入口。外部 npm 版 dsh 无权管理 desktop 配置。支持 web 的 CLI 可用 `dsh plugin --profile web add @zh0vy4n/dsh-ops-kit@0.4.0`。安装目标为包含 `package.json` 的包根目录。若宿主提供 `plugin_manager` 接口，可参考以下参数。

```text
plugin_manager action=install_bundle target=<包根目录的绝对路径>
plugin_manager action=remove_bundle id=dsh-ops-kit
```

`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`。`dsh/index.js` 注册三个工具和可用的交互命令，不会在加载时执行项目命令。

- **kit_plan** 本地预览分工。传入 `{"goal":"设计订单导出功能，给出脱敏方案和测试用例。项目规则：订单编号只保留后四位。","mode":"dual"}`。返回每一步的任务、执行器、模型、职责和选择理由。`team` 预览共用订阅方案。只预览时不读登录、项目记忆或队列，不调用模型。最多 2048 个字符、12 步。实际派发和记忆管理需到面板操作。
- **kit_dream** 支持 `daily`、`weekly`、`card`、`status`、`after-deploy`。默认预览，显式传 `apply: true` 才允许写入。
- **kit_verify** 调用 Python 3.10+，检查配置中的脚本及 HTML 内联脚本。`changed` 只检查改动，`quiet` 精简输出，`probes` 可选 `default`、`all` 或指定名称。配置中的探针会执行项目代码，只在可信项目里启用。

配置模板见 [kit.config.example.json](../kit.config.example.json)。把副本放在目标项目里，调整相对路径。工具参数 `config` 优先于插件配置 `configPath`，建议用绝对路径。无配置时日结和检查工具会返回错误，分工预览仍可用。检查通过只表示配置范围内的检查通过，发布仍需项目自己的验收。

## 同步 Skill

运行命令时写明目标目录，包含最后一级 Skill 文件夹名。首次同步只复制公开文件，重复同步会覆盖清单内的旧版，保留本地配置和额外文件。

```sh
node scripts/sync-skill.mjs ../skills/dsh-ops-kit
node scripts/sync-skill.mjs ../skills/dsh-ops-kit --check
```

不带路径时优先取 `KIT_SKILL_DEST`，否则使用相对包目录的 `../../.claude/skills/dsh-ops-kit`。`--check` 对照全部公开文件，在有差异或受管子目录有多余文件时返回非零退出码。Windows、macOS 和 Linux 走同一份同步逻辑。

## 不安装也能验

运行 `node scripts/test-open.mjs` 检查入口、离线限制和重复打开。运行 `node scripts/test-plugin.mjs`，脚本模拟 DSH 工具注册，在临时项目上验证分工预览、日结和发版检查。运行 `node scripts/selfcheck.mjs` 可继续验证无配置退出、真实写入测试、包名一致和副本核对。真实宿主加载需要另行验证。
