# 两种形态：skill 与 dsh 插件包

同一份目录既是 **skill**（模型按描述想起它、加载纪律文本），又是 **dsh bundle**（装进 profile 后多了两个工具，schema 每次请求都进模型视野）。两种形态共用 `bin/` 里的同一套脚本，没有第二份实现。

## 1 · 当 skill 用（零安装）

把整个目录拷进任意 skills 目录，名字就是目录名，`SKILL.md` 在根上：

```bash
node scripts/sync-skill.mjs                      # 默认同步到 <repo>/.claude/skills/dsh-ops-kit
node scripts/sync-skill.mjs <目标目录>
node scripts/sync-skill.mjs --check              # 只比对，治两份副本漂移
```

skill 只是「文本 + 命令」，`bin/` 里的脚本仍由人/模型手动调；换台机器只需拷目录 + 一份 `kit.config.json`。

## 2 · 当 dsh 插件包用（bundle）

包形态在 `package.json` 里：

```json
"exports": { ".": "./dsh/index.js" },
"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
```

- `dsh/index.js` 导出 `name` / `inject = ['tools']` / `apply(ctx, config)`，在 apply 里用 `ctx.effect` 注册两个工具：
  - `kit_dream`：跑 `bin/dream.mjs` 的五个模式（daily / weekly / card / after-deploy / status），默认 dry-run；
  - `kit_verify`：跑 `bin/verify.py`（语法 + 内联脚本 + 探针），可选 `probes` / `changed` / `quiet`。
- 工具只是转发：规则全在 `bin/` 里，插件不含业务逻辑，也没有一条会自己执行的动作——不调用就什么都不发生。
- `cordis.patch.yml` 只有一行 insert，`config` 里可以给 `configPath` 指定默认配置路径。
- `locale/*.json` 提供插件面板的标题/描述，`icon.svg` 是图标（原创，随包分发）。

### 怎么装（**本仓库 intentionally 不做**，装到本机 or not 由用户决定）

```text
plugin_manager action=install_bundle target=<本包的绝对路径>   # 装进当前 profile
plugin_manager action=remove_bundle   id=dsh-ops-kit           # 卸掉
```

或者发布后按名字装：`npm publish` 之后由市场/`plugin_manager` 按包名解析。发布前必须改四处，否则两处名字对不上会装不上：

| 要改的 | 位置 |
|---|---|
| 包名 | `package.json` 的 `name`（建议带 scope，如 `@you/dsh-ops-kit`） |
| 补丁行 name | `cordis.patch.yml` 里 `name:` 必须与包名逐字一致 |
| `id` | `cordis.patch.yml` 的 `id`，profile 里唯一即可 |
| 展示文案 | `locale/en.json`、`locale/zh.json` 的 `meta.title` / `meta.description` |

## 3 · 不装也能验（改完必跑）

```bash
node scripts/test-plugin.mjs     # 假 ctx 加载 dsh/index.js：断言两个工具注册成功 + 夹具上 exit=0
node scripts/selfcheck.mjs       # 14 项：语法 / 样例配置 / 无盘符路径 / 夹具 daily / 夹具 verify / 0 条防呆 / 无配置不写文件 / 实例配置被 gitignore / 插件自测 / 包名四处一致 / 发布必需文件
```

`test-plugin.mjs` 就是「不装进 dsh 也能证明它符合插件形态」的那道验证：它用假 `ctx`（`tools.register` + `effect`）调 `apply`，再把工具真跑一遍。

## 4 · 边界

- 本仓库不把 kit 装进 `~/.dsh`（不写 profile、不写全局 skills 目录）；要装是用户的一次显式动作。
- 装成 bundle 后改动对所有会话生效，且替换已装包要重启宿主；只想要纪律文本时用 skill 形态即可。
- 两种形态的纪律是同一份 `SKILL.md`，别只更新一份。

## 4.5 发布报 403：要 2FA 或带 bypass 的 token

```
npm error 403 Forbidden - PUT https://registry.npmjs.org/@scope%2fname
npm error Two-factor authentication or granular access token with bypass 2fa enabled is required
```

这不是权限或名字问题（`npm view` 的 404 只是「还没发布成功」）。npmjs 对**发布**强制两步验证，两条路：

1. **现取验证码**（最省事）：`npm publish --registry=https://registry.npmjs.org --access public --otp=123456`，6 位码 30 秒一换，过期就重取。
2. **建 granular token 并勾 Bypass 2FA**：npmjs → Access Tokens → Granular Access Token → 权限 Read and write、scope 选包所在 scope、勾 bypass → 写进用户级 .npmrc：
   `//registry.npmjs.org/:_authToken=<token>`。**token 等于密码，不要贴进对话、不要进 git。**

账号没开 2FA 时先开（发布必须有），否则永远 403。

## 5. 发布前检查（谁按名字装，靠这一步）

形态验证已经做完，剩下的是发布手续。按顺序，前两项机械，后两项只有维护者能做：

| # | 项 | 状态 | 怎么做 |
|---|---|---|---|
| 1 | 包内文件齐（含 LICENSE / CHANGELOG） | 已过 | `npm pack --dry-run` 应出现 18 个文件 |
| 2 | 解包后自检 | 已过 | 解开 tarball 直接跑 `node package/scripts/selfcheck.mjs`（不依赖仓库、不依赖 bash） |
| 3 | 包名与 scope | **待定** | 裸名 `dsh-ops-kit` 目前 registry 里是 404（空闲），但会被抢；建议改成 `@<scope>/dsh-ops-kit`——改时`package.json` 的 name 与 `cordis.patch.yml` 的 `name` / `id` 必须同时改，selfcheck 第 1 步会拦不一致 |
| 4 | 发布凭据 | **待办** | `npm whoami` 现在是 `need auth`；`npm adduser`（或写 `~/.npmrc` 的 `_authToken`） |

发出去以后还有两步验收（做完才算「按名字装」成立）：

1. `npm view <name> version` 能看到刚发的版本号；
2. 干净目录 `npm i <name>` → 面板 `install_bundle target=<该 node_modules 里的包目录>` → 出现 `kit_dream` / `kit_verify` 两个工具。

**本仓库不做这两步的任一步**：不 `npm publish`、不写 `~/.npmrc`、不安装到本机。发布是维护者的动作，不是 agent 的。