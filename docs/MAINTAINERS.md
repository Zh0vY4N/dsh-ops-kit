# 维护者手册

## 把一次修改验到可以分发

在仓库根目录使用 Node.js 24+、npm 和 Python 3.10+。插件与传统 Skill 工具仍支持 Node.js 20+。这些命令可以离线运行。

```sh
npm test
npm run demo
npm run audit:package
npm pack --offline
```

| 命令 | 通过条件 |
| --- | --- |
| `npm run selfcheck` | 语法、配置、日结写入、无法解析时的告警、无配置退出、插件执行和 Skill 副本核对均通过 |
| `npm run test:package` | 额外文件、隐私样例和被改过的副本能被识别，原有用户文件保留 |
| `npm run test:panel` | 验证一键启动、重复打开、端口占用、离线隔离、排队、中断恢复和预算限制 |
| `npm run test:guards` | 使用模拟接口检查真实会话的准入条件，不消耗真实配额 |
| `npm run test:team` | 测试目标拆解、任务分配、独立复核、项目记忆和中断重开 |
| `npm run test:deepseek` | 使用合成数据检查独立协作的账户与余额限制，不触发实际扣费 |
| `npm run demo` | 独立子进程写入进度，重开同一个临时数据库完成 100 步演练 |
| `npm run audit:package` | 逐文件扫描通过，npm 实际打包清单与 Skill 公开清单一致 |

`npm test` 包含表格前六项。自检使用临时合成项目。可用 `KIT_TMPDIR` 指定已存在的临时目录，用 `KIT_SKILL_DEST` 只读核对已有副本。显式指定 `KIT_FIXTURE` 和 `KIT_GUARD` 时，自检会对这些测试目录执行日结写入，请只使用可丢弃的夹具。

## 公开范围

`package.json` 的 `files` 逐条列出要分发的文件。npm 自动附带的 `package.json` 也在比对范围内。新增面板文件、文档、测试和本地化资源时同步登记，保持精确文件名。复制 Skill 请使用 `scripts/sync-skill.mjs`，直接拷贝整个仓库可能带出个人配置。

`npm pack` 默认经 `prepack` 执行离线检查。它会拦截非公开文件类型、目录和通配符、路径链接、缺失文件、常见账号标识、本机路径、联系方式及凭据特征。检查只报告类别和所在行。不要用 `--ignore-scripts` 绕过正式打包的检查。

自动检查有边界。将源码上传到公开仓库前还要单独检查 Git 变更和历史，手工检查组织内部名称、任务原文、会话内容、日志、数据目录、密钥文件与本机配置。截图只用合成项目，逐屏检查浏览器标签、地址栏、侧栏和浮层。PNG 元数据检查无法判断像素内容。视频、字幕与音频需单独复核。

## 独立安装回归

在空目录执行以下命令，把文件名替换为上一步产物的实际路径。不要将真实配置放进安装目录。

```sh
npm install --offline --ignore-scripts --no-audit --no-fund ../zh0vy4n-dsh-ops-kit-0.4.0.tgz
npx --no-install dsh-ops-kit --help
node node_modules/@zh0vy4n/dsh-ops-kit/scripts/selfcheck.mjs
npx --no-install dsh-ops-kit
```

在未设置 `DSH_OPS_SUBSCRIPTION` 的终端启动，确认首页只提供模拟执行。用 `Ctrl+C` 退出。在真实 DSH 宿主安装、调用订阅服务和发布到远端均属于独立操作，模拟检查不能证明这些步骤已经完成。

## 分支改名与发布

派生包可运行 `node scripts/rename-package.mjs @your-scope/your-kit`，再运行 `node scripts/rename-package.mjs --check`，核对包名、Cordis 补丁、DSH 插件和 Skill 名称。派生仓库还需同步更新仓库链接、示例命令和本地化文案。

正式发布前先核对版本、变更记录、许可证、公开链接和最终归档。由维护者确认范围并使用自己的发行流程。仓库不保存发布凭据。
