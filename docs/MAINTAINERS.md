# 维护者手册

只给**改这套 kit 的人**看。装它、用它干活的人读 `README.md` 就够。

## 1. 脱敏清单（把这套东西开出去之前必须处理）

结构可以开源，**数据和凭据不行**。下面每一条都是从源仓库往外拷时最容易顺手带出去的：

1. **带明文密钥的部署配置（`wrangler.toml` 一类）与任何 `*.key`。** 这些文件里的值是线上鉴权本身（推送、心跳、通知），拿到就能替持有者发消息；而且这类配置常被整目录上传到公开静态站，密钥等于已经贴在网上。
2. **采集端的去重水位文件（`*-seen.json` 一类）。** 里面是条目指纹、抓取时间和机器标识，能反推数据来源、抓取频率和「哪些内容被特意跳过」。
3. **账号/凭据文件（`portal-account.json` 一类）。** 登录态与身份字段同库；泄漏等于把「谁在这台机器上采集」和「用什么身份采集」一起交出去。
4. **学号 / 姓名 / 手机号等身份字段（任何日志、状态卡、探针夹具里）。** 可直接关联到具体个人，属于个人信息，不是「示例数据」。
5. **安装包（`web/app/*.apk` 一类）。** 包内含接口地址、版本常量、内测码与签名信息，且体积大、容易被顺手当成「分发渠道」。
6. **`.probe/` 里带真实数据的夹具（`a.json` / `p.json` / `s.json` 一类）。** 真实条目原文 + 时间 + 来源，等于把采集结果连同采集能力一起送人；夹具只保留结构和字段名，值全部换占位符。
7. **lessons / guardrails 的正文。** 结构（分组、卡字段、已废止口径、豁免段）可以开源，条目内容要换成通用示例——真实条目里常带业务内部叫法和失效时间点。

处理方式：开源副本只留 `*.example` 与空模板，真实配置、真实夹具、真实条目留在私有仓库；提交前跑一遍关键词检查（业务名、绝对路径、密钥前缀）确认命中为 0：

```bash
grep -rn "<业务名>\|<业务域名>\|D:/\|C:/" . --include=*.md --include=*.mjs --include=*.py --include=*.json
```

## 2. 改名：四处联动，一条命令

包名一发布就改不动，所以先定名再发。四处指：`package.json.name`（全名，可带 scope）、`cordis.patch.yml` 的 `id`（短名）与 `name`（全名）、`dsh/index.js` 的 `export const name`（短名）、`SKILL.md` frontmatter 的 `name`（短名）。

```bash
node scripts/rename-package.mjs --check                     # 只比对，四处不一致就退出 1
node scripts/rename-package.mjs @你的scope/dsh-ops-kit       # 统一改（短名自动去掉 scope）
node scripts/selfcheck.mjs                                  # 其中一步专门验四处一致
```

## 3. 发布链路（维护者手动）

```bash
npm login   --registry=https://registry.npmjs.org
npm whoami  --registry=https://registry.npmjs.org
npm publish --registry=https://registry.npmjs.org --access public --otp=123456
npm view <name> version --registry=https://registry.npmjs.org
```

发布 **必须** 指向 npmjs；国内常用镜像只用于装包（镜像不接受个人发布，注册页会直接报 `Public registration is not allowed`）。scoped 包必须带 `--access public`。

### 常见报错对照

| 报错 | 真正原因 | 怎么办 |
|---|---|---|
| `E403 ... Two-factor authentication or granular access token with bypass 2fa enabled is required` | 账号没现取 2FA 码，或 token 没勾 bypass | 加 `--otp=<6位>`；或建 granular token（Read and write + bypass 2FA）写进用户级 .npmrc |
| `E409 ... Cannot publish over previously staged version "x.y.z"` | 上一次 2FA 未完成，版本被暂存 | 先 `npm stage list <name>`：有就 `npm stage approve <id> --otp=`，不想留账就 `npm version patch --no-git-tag-version` 换个版本号重发 |
| `E404` 于 `npm view` | 还没发布成功（不是名字问题） | 先让 `npm publish` 成功再看 |
| `E404` 于 `curl registry.npmjs.org/<name>` | 名字空闲 | 正常，可以占 |

### 发出去之后验三层

1. `npm view <name> version` 回版本号。
2. 干净目录 `npm i <name>` → 解开的包目录里跑 `node scripts/selfcheck.mjs` 全绿（只有夹具/副本相关项 SKIP）。
3. 插件面板 `install_bundle target=<node_modules 里的包目录>` → 工具列表出现 `kit_dream` / `kit_verify`。

## 4. 发新版

```bash
npm version patch --no-git-tag-version     # 目录没有 git 仓库时必须加这个开关
node scripts/selfcheck.mjs
npm publish --registry=https://registry.npmjs.org --access public --otp=123456
```

npm 上同一版本号不可覆盖，改了 README 也要发新版本号才看得到。
