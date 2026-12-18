# 单点登录开发约束

本文件约束在本仓库工作的人和智能体。“本插件”一节是本仓库特有的约定，“通用约束”一节是 DSH 插件的工程规范。

## 本插件

通过 OpenID Connect 在浏览器中登录 DSH，按邮箱管理访问权限。用于 DSH Web，以及装有网页桥接的桌面端。这是安全相关的插件，下面的约束优先于便利。

- **包名**：`@dsh-awesome/dsh-sso-login`。
- **slot 与宿主钩子**：`settings.section` 与 `settings.section.icon`（“设置 → 单点登录”，`order` 为 25，占用 Web profile 下被停用的远程连接分区的位置）。只在浏览器中注册，注册前不带 `X-DSH-SSO-Login` 头 `GET` 设置路由，返回 404（插件没有运行）时不注册；宿主对 `HEAD` 一律返回 404，不能用来探测。服务端钩子为 `webserver/request`（`prepend`）、`webserver/upgrade`，Web profile 下还有 `webserver/entry-url`。
- **路由**：`/api/dsh-sso-login/settings`，桌面端另有只接受 `POST` 的 `/api/dsh-sso-login/address`。修改必须带 `X-DSH-SSO-Login: 1`，且请求者是令牌用户或管理员。
- **登录路径是对外约定**：`/oauth2/start`、`/oauth2/callback`、`/oauth2/sign_out` 已登记在用户的身份服务中，不能改名。
- **宿主配置补丁**：`cordis.patch.yml` 向 `authentication-token` 注入 `dshSsoToken`；向 `connection` 注入 `dshSsoAddress`，把桌面端公开地址的主机加进 `trustedHosts`（服务缺失时按空列表处理，宿主的设置页会在 profile 覆盖注入列表后重新求值这一层）；在 Web profile 下停用 `remote-connection`。因为 `connection` 等待 `dshSsoAddress`，插件顶层只注入 `profileContext` 和 `webStartup`，提供服务后再用 `ctx.inject` 等 `webServer` 和 `connection`。插件启动失败会撤下它提供的服务，DSH 随之拒绝启动：Web profile 在等待连接前校验 `settings.json`，让原因出现在启动输出里；桌面端在可能出错的步骤之前提供服务，`address.json` 读不了时当作没有保存。profile 补丁覆盖 `connection` 时不能写 `inject`（写法见 README“在桌面端使用”）：DSH 会跳过不兼容的插件和它的补丁，profile 补丁却总会生效，写进 `dshSsoAddress` 会让插件没加载时 DSH 无法启动。`examples/sso-only.patch.yml` 是给用户的可选防护补丁，与 README 保持一致。改动补丁要说明对未加载插件时的影响。
- **桌面端**：只在网页桥接提供 `dshWebBridge` 时运行。公开地址保存在 `address.json`，必须是不带路径的 HTTPS 地址；没保存时使用网页桥接的地址，不能开启单点登录。改动在重启 DSH 后生效，开启单点登录期间不能修改。只有 Host 等于公开地址的请求经过本插件，回环地址和桌面窗口仍用 DSH 自己的登录。令牌登录始终保留，不提供“停用令牌登录”。
- **会话和 Cookie**：会话 Cookie 使用 `__Host-` 前缀、`Secure`、`HttpOnly` 和 `SameSite=Strict`；会话 8 小时过期，重启 DSH 后失效。改动这些属性前先说明安全影响。
- **秘密数据**：客户端密钥、令牌、授权码、回调参数和会话标识不写日志，不出现在错误信息和界面中。`settings.json` 以 `0600` 原子写入。
- **登录流程的测试**：改动登录、会话、授权名单或设置接口时，在 `test/login.test.mjs` 补上相应断言，并运行 `npm run test:dsh`（用真实的 DSH CLI）和 `npm run test:browser`（用 Chrome 和 Playwright Core）。这两个脚本是本插件额外的测试入口，需要的环境见 README 的“开发”一节。
- **配置文件**：设置保存在 `settings.json`，桌面端的公开地址保存在 `address.json`，都位于 profile 下的 `dsh-sso-login` 目录，可用 `DSH_SSO_DIR` 指定绝对路径。文件必须包含管理员邮箱，且管理员在授权名单内，否则插件拒绝启动。
- **捆绑依赖**：`openid-client`（连同 `oauth4webapi`、`jose`），许可证由构建脚本汇总进 `dist/THIRD-PARTY-NOTICES.txt`。
- **服务端登录页**：`src/server/pages.ts`、`login.css`、`login-locales.ts` 渲染未登录时的页面。这些页面不加载宿主 CSS 和客户端代码，所以文案单独放在 `login-locales.ts`（遵循同样的文案规则），样式只能写死颜色，用 `light-dark()` 适配深色模式，字号、圆角和颜色取宿主的对应值。`src/types/styles.d.ts` 声明以文本导入的 CSS。
- **额外的脚本和文件**：`test:dsh`、`test:browser` 两个脚本见上；`files` 多出 `examples`，用来分发防护补丁示例。`test/harness.mjs`、`provider.mjs`、`mock-fetch.mjs` 是测试共用的辅助模块，由测试文件导入。

## 通用约束

规范以当前安装的 DSH 为准：下文数值读自 DSH 0.3.0-rc.3，与宿主源码有出入时相信宿主，并回头更新本文件。

### 工作方式

- 每个插件是独立的 git 仓库。动手前先看 `git status`：有不是你做的未提交改动，说明有人正在改，只做精确的小改动，不重排、不改写别人的代码和文案，不碰暂存区，并在报告里说明。
- 只改本仓库内的文件。
- 提交、推送、发布 npm 包、创建 GitHub Release、把插件装进本机 DSH，都要用户明确要求。任何改变外部系统状态的操作（`git push`、`npm publish`、GitHub API 写操作等）执行前再确认一次，并列出目标和范围。
- 提交信息用英文 Conventional Commits：`feat:`、`fix:`、`docs:`、`test:`、`refactor:`、`chore:`，不兼容的改动加 `!`（如 `feat!:`）。
- 交付前 `npm run check` 必须通过。没有验证到的部分在报告里明说。

### 改动范围

写代码、修问题或重构前先读 `.agents/skills/karpathy-guidelines/SKILL.md`。最要紧的几条：

- 先列出要改的文件和你的假设，需求有歧义就问。
- 原地修改优先：默认改现有的文件、函数和组件，不新建 `-v2` 副本、兼容层或包装器绕开原逻辑。
- 新建文件前先全局搜索可复用的实现，并说明为什么不能放进现有文件。拆不拆文件按“工程结构”一节的拆分标准。
- 只改与需求直接相关的代码，不顺手重构，不改无关的格式和文案。
- 插件不兼容自己的旧版本：不保留旧配置格式、目录或行为的兼容代码，README 不写升级说明。被替代的旧代码和废弃文件在同一次改动里删掉。
- 不在仓库里留临时脚本、调试文件、副本和没人要的总结文档。交付前看一眼 `git status`，意料之外的新文件合并回去或删掉。

### 版本号

- 版本号遵循 SemVer，只代表已发布的版本。同一批未发布的改动沿用同一个版本号，修改代码、测试、本地打包或推送源码时都不改。需要区分不同构建时，用不同的产物目录（如 `artifacts/review/`），不要改版本号，更不要每打一次包就加一次。
- 以 npm 上已发布的最新版本为基准（`npm view <包名> versions`）。工作区的版本号只能等于它（还没决定发布），或比它高一级（本次发布要用的版本）；不能跳级，不能回退，不能重复使用已发布过的版本号。
- 仅在正式发布或用户明确指定版本时调整。发布时：只修复问题升修订号；新增功能或改变行为升次版本号；`0.x` 阶段的不兼容改动也升次版本号。
- 同步修改 `package.json` 的 `version` 和 `package-lock.json` 中根包的两处版本号（顶层 `version` 和 `packages[""].version`），其余依赖版本和 DSH 兼容范围保持不变。发布的 git 标签为 `vX.Y.Z`。
- `engines.dsh` 列出逐个验证过的 DSH 确切版本，用 `||` 连接，旧版本在前，例如 `0.3.0-rc.2 || 0.3.0-rc.3`。不写 `^`、`~`、`>=` 这类范围。DSH 发布新版本后，先在新版本上跑检查并人工审查界面，通过后再把它加进列表；宿主接口变化导致旧版本不再可用时，从列表中移除。
- DSH 要求 Node.js `^24.22.3`，构建目标统一为 `node24`，不写 `engines.node`。

### 工程结构

```
.github/README.md      中文说明，结构见“文案”
cordis.patch.yml       把插件插入宿主配置树
icon.png               插件页图标
locale/{zh,en}.json    只放插件元信息 meta
scripts/build.mjs      共用的构建脚本：esbuild 打包，汇总第三方许可证
src/
  shared.ts            两端共用：name、路由路径、类型、纯函数
  server/index.ts      导出 name、inject、apply
  client/index.tsx     导出 inject、apply，只做 slot 注册
  client/context.ts    用到的宿主上下文类型
  client/locale.ts     全部界面文案
  client/components/   组件，一个文件一个导出的组件
  client/hooks/        use-xxx.ts
  client/lib/          不依赖 React 的逻辑：请求、格式化、状态
  client/pages/        整页或整个设置分区
  client/styles/layout.css
  types/dsh-ui.d.ts    宿主组件库的类型声明，只声明用到的
test/*.test.mjs
```

- 目录树列的是独立文件放在哪里，不是必须建齐的模板。拆不拆文件按使用方和规模定：
  - 只有一个使用方、30 行左右以内的组件、hook、函数、类型和常量，写在使用它的文件里，组件写成文件内不导出的局部组件；
  - 超过这个规模，或者有两个以上使用方的，才单独成文件；
  - 合并后的文件明显过长（约 200 行以上）或混进了不相干的职责时，保留按职责的拆分，不要为了少一个文件把它们塞在一起。
- 拆分标准让位于硬性规定：`client/index.tsx` 只做注册，宿主接口类型只在 `context.ts` 声明，测试加载 `dist`。
- 包名为 `@dsh-awesome/<目录名>`。`cordis.patch.yml` 中插入项的 `id` 是目录名，`name` 是完整包名。补丁改动宿主已有配置时，要用注释说明为什么必须这样做。
- `.prettierrc`、`.prettierignore`、`.gitignore`、`tsconfig.json`、`scripts/build.mjs` 是统一的工程基线，不在本仓库单独修改。
- `package.json` 固定 `"private": true`、`"type": "module"`、`"main": "./dist/index.js"`；`exports` 导出 `.`、`./client`、`./cordis.patch.yml`、`./locale/*.json`、`./package.json`；`files` 至少包含 `dist`、`icon.png`、`locale`、`cordis.patch.yml`。基础脚本为 `build`（`tsc --noEmit && node scripts/build.mjs`）、`check`（`npm run build && prettier --check . && npm test`）、`test`（`node --test test/*.test.mjs`）、`prepack`（`npm run build`）。确实需要额外的脚本或文件时，在“本插件”一节说明原因。
- 构建只读取 `src/client/styles/layout.css` 一个样式文件，服务端可以用文本方式导入 `.css` 和 `.py`，客户端可以导入 `.png`。
- `package.json` 的 `description` 与 `locale/en.json` 的 `meta.description` 完全相同。`dsh.client.inject` 列出客户端实际用到的宿主包，不多也不少。`dsh.client.external` 列出 primitives 之外要直接 `import` 的宿主客户端模块（写 `<包名>/client`），共用的 `scripts/build.mjs` 会把它们留在 bundle 之外，运行时由 DSH 的模块表提供；同一个包也要写进 `dsh.client.inject`。
- 依赖全部放在 `devDependencies`，锁定确切版本。当前基线：`typescript 5.9.3`、`esbuild 0.28.1`、`prettier 3.7.4`、`@types/node 24.13.2`、`@types/react 19.2.17`，不在本仓库单独升级。
- 运行时不依赖 `node_modules`，一切打进 `dist`。构建脚本根据 esbuild 的 metafile 找出所有打进来的包（包括间接依赖），把它们的许可证汇总到 `dist/THIRD-PARTY-NOTICES.txt`，缺少许可证文件时构建失败。需要单独分发 `dist` 文件的地方（例如远程安装）要带上这个文件。
- 构建产物 `dist/`、打包产物 `artifacts/` 不提交。
- 文件名：组件用 `PascalCase.tsx`，其余用 `kebab-case.ts`。

### 代码风格

- TypeScript 开启 `strict`、`noUnusedLocals`、`noUnusedParameters`。不用 `any`；宿主接口只在 `context.ts` 声明用到的部分，真实形状去宿主源码核对。
- 用 Prettier 格式化（120 列、单引号、尾逗号），不手工对齐。
- 注释用英文，只写代码本身看不出来的原因：宿主的约束、数值的来历、为什么不用更直接的写法。不写“做了什么”，不写修改记录。
- `client/index.tsx` 只做注册，每个 slot 一段 `ctx.slots.inject(name, () => ctx.slots.register(…))`。slot 的 `id`、`key` 用 `shared.ts` 里的 `name`，不重复写字符串。
- 服务端路由注册为绝对路径 `/api/<目录名>/…`，常量写在 `shared.ts`。宿主路由只接受 `GET`、`HEAD`、`POST`，路径精确匹配，参数放在查询串，只有实例所有者能访问。
- 改变状态的 `POST` 带自定义请求头（名称见“本插件”一节），服务端校验它，挡住跨站表单请求。
- 客户端请求相对文档地址解析，DSH 部署在带路径前缀的反向代理后面时才能用。不要直接请求 `/api/…`，WebSocket 地址同理：

  ```ts
  fetch(new URL(apiPath.slice(1), document.baseURI), { cache: 'no-store', redirect: 'error', signal });
  ```

- 请求都能取消、有超时。组件卸载或页面隐藏时停止轮询。请求失败时保留上一次成功的数据，标记为离线，不清空界面。
- 日志和错误信息不包含令牌、密钥、密码、Cookie、完整请求参数或用户数据。
- 服务端随插件分发的 Python 脚本只用标准库，以 `python3 -I -B` 运行，兼容“本插件”一节声明的最低 Python 版本。

### 界面：使用宿主组件和样式变量

插件要看起来像 DSH 自带的一部分。拿不准时，打开宿主在同一位置的实现照着写，不要自己发明。宿主源码和每个包的 `README.zh.md` 在 `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar` 的 `dsh/node_modules/@deepseek-ai/` 下。

**组件**：一律从 `@deepseek-ai/dsh-client-ui-primitives/client` 引入，在 `src/types/dsh-ui.d.ts` 声明，声明的每个名字都必须是宿主真实导出的。

- 可用：`Button`、`Input`、`Tag`、`Modal`、`Tooltip`、`Menu`、`Toast`、`StateDot`、`SegmentedControl`、`SegmentedTabs`、`Switch`、`Checkbox`、`ConnectionIndicator`、`SettingsForm` 系列、`useClipboardCopy`、`relativeTime`、`isMobileDevice`。宿主有的组件不要自己再画一个。
- 宿主没有 Select、Spinner、EmptyState、Card 和列表行。加载中用 `<StateDot state="ongoing" />`，其余照宿主同位置的版式自己排。
- `Button`：`variant` 为 `primary`、`ghost`（默认）、`outline`、`toolbar`，`size` 为 `md`（高 36）或 `sm`（高 28）。行内操作和页头按钮用 `sm`，次要操作用 `outline`，页面或分区的主操作用 `primary`。
- `Tag` 只表示状态（已启用、测试版），操作结果用行内文字（`role="alert"` / `role="status"`）或 `Toast`。
- 只有图标的按钮用 `Tooltip` 提供名称，不用 `title`。
- 图标命名为 `Icon<图形><Outline|Fill><Regular|Medium>`。默认用 Regular；Medium 只用在侧边栏、设置导航、页头返回这类导航位置。尺寸：行内和菜单 14，`sm` 按钮内 13，独立图标按钮 16，页头、弹窗、Toast 18，空状态 24。

**样式变量**：样式只写在 `client/styles/layout.css`，构建时内联。

| 类别     | 变量                                                                                                                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 字体     | `--dsw-font-xl-24`（24/32/600）、`-l-20`（20/28/500）、`-m-18`（实为 16/28/500）、`-base-16`、`-base-strong-16`、`-s-14`（14/22）、`-s-strong-14`、`-xs-13`（13/20）、`-xs-strong-13`、`-xxs-12`（12/18）、`-xxs-strong-12`、`-xxxs-11`（11/14）、`-xxxs-strong-11` |
| 圆角     | `--dsw-radius-xs` 4、`-sm` 8、`-md` 12、`-lg` 16、`-xl` 20、`-panel` 28                                                                                                                                                                                             |
| 文字色   | `--dsw-alias-label-primary`、`-secondary`、`-tertiary`、`-caption`                                                                                                                                                                                                  |
| 状态色   | `--dsw-alias-state-business-primary`、`-state-error-primary`、`-state-warn-primary`、`-state-warn-tertiary`                                                                                                                                                         |
| 边框     | `--dsw-alias-border-l2`（分隔线、卡片）、`-l3`（输入框、图标框）                                                                                                                                                                                                    |
| 交互底色 | `--dsw-alias-interactive-bg-hover`、`-active`、`-hover-danger`                                                                                                                                                                                                      |
| 提示浮层 | `--dsw-alias-tooltip-bg`、`--dsw-alias-tooltip-label`                                                                                                                                                                                                               |
| 焦点     | `--dsw-focus-ring-width`、`--dsw-focus-ring-color`（宿主默认不设置，必须带回退值）                                                                                                                                                                                  |
| 动效     | `--ds-transition-duration` 0.2s、`-fast` 0.1s、`-slow` 0.3s                                                                                                                                                                                                         |
| 侧边栏   | `--dsh-sidebar-inline-padding` 8px、`--dsh-sidebar-row-padding` 12px、`--dsh-sidebar-label-gap` 6px、`--dsh-sidebar-paint-inset` 3px                                                                                                                                |
| 窗口     | `--dsh-frame-top-clearance`（macOS 红绿灯条让出的高度）                                                                                                                                                                                                             |

不存在的变量不会报错，只会让那条声明失效。用新变量前先在宿主的 `dsh-client-ui-theme/src/styles/*.css` 里确认它存在。

**样式规则**：

- 颜色只用 `--dsw-alias-*`，不写死颜色，否则深色模式（`body[data-ds-dark-theme]`）会出错。需要混色时用 `color-mix()` 混变量。
- 字号和行高凑得上某个字体变量时写 `font: var(--dsw-font-…)`，不拆成字面量。字重只用 400 和 500。
- 选择器以插件根类名 `.<目录名>` 开头。可以在前面加宿主状态，如 `html[data-platform='darwin'] .<目录名> …`。用 `:has()` 改宿主元素属于依赖宿主 DOM，能不用就不用，用了要写注释说明原因。
- 显式写 `box-sizing: border-box`，宿主没有全局重置。
- 能直接用宿主变量时不要再定义别名。确实需要自定义属性时，用去掉 `dsh-` 的插件名作前缀（如 `--status-panel-…`），不要用 `--dsh-`、`--dsw-`、`--ds-`，这些前缀留给宿主。自定义属性只在定义它的元素内生效，渲染到根节点以外的弹窗用不到。
- 边框和分隔线为 `0.5px solid`。圆形和胶囊形配 `corner-shape: round`。
- 焦点环写成 `outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary))`。
- 悬停样式放进 `@media (hover: hover)`；按下态（`:active`、`aria-pressed`）放在外面。
- 有过渡或动画就同时写 `@media (prefers-reduced-motion: reduce)` 把它关掉。
- 文本输入框在 `@media (pointer: coarse)` 下字号不小于 16px。
- 不写裸的 `autoFocus`：弹窗用 `data-modal-autofocus`，页面输入框用 `autoFocus={!isMobileDevice()}`。

**版式**：

- `sidebar.footer.action`：展开态内容与“设置”一行左对齐，`padding-inline: var(--dsh-sidebar-row-padding, 12px)`、`gap: var(--dsh-sidebar-label-gap, 6px)`，字号 14/22，图标 16（Medium），圆角 `--dsw-radius-md`；收起态（`wide === false`）为 36×36 居中方块，图标 18，名称由 `Tooltip` 提供。两种栏宽都要看。
- `main` 页面：内容列最宽 960px 居中，左右内边距 `clamp(24px, 4vw, 48px)`（窄于 768px 时 20px），底部 48px。页头顶部 28px，macOS 再加 `var(--dsh-frame-top-clearance, 0px)`，页头带 `data-window-drag`。标题 `<h1>` 用 `--dsw-font-l-20`，说明文字 13/20 次要色。列表行无边框，悬停底色向两侧各伸出 8px（`margin: 0 -8px` 加 `padding-inline: 8px`），让行内容与标题对齐。
- `settings.section`：宿主不画分区标题，插件自己渲染 `<h2>`（18/28/500）。注册时带 `order`（大于 25）和 `settings.section.icon`（Medium 16）。分组间距 24–28px，行 `padding: 16px 0`，行之间用 0.5px 分隔线；行内操作用 `Button variant="outline" size="sm"`。
- `sidebar.panellist`：只注册图标和 `label`（取自 `locale.ts`），按钮和选中态由侧边栏绘制。`id` 与打开的 `main` 页面的键相同，`order` 排在宿主的“插件”（0）和“自动化任务”（10）之后；图标组件按传入的 `size` 渲染 Regular 图标。入口已经放在别处（如页脚摘要）时不再注册。
- 插件页配置：只注册 `settings.section` 时，插件页会重复显示标题。需要在插件页显示配置时，同时注册 `plugins.bundle.config`（`key` 为包名，props `{ view: 'page' | 'summary' }`），并在 `dsh.client.inject` 中加入 `@deepseek-ai/dsh-client-ui-plugin-manager`。入口是侧边栏面板的插件不注册 `plugins.bundle.config`：插件页不放“在侧边栏中打开”之类的说明或跳转按钮，入口只留在侧边栏。
- 状态：加载中用骨架或居中的 `StateDot`，容器带 `role="status"` 和 `aria-label`；后台刷新不闪加载态。错误提示块为警告图标、`<p role="alert">` 加 outline 小按钮“重试”。破坏性或不可撤销的操作一律用 `Modal` 确认，取消按钮带 `data-modal-autofocus`，操作进行中不能关闭弹窗。

### 文案

- 界面字符串全部写在 `client/locale.ts`：`zh` 是基准，`const en: typeof zh` 保证两种语言的 key 一致，`meta` 从 `locale/*.json` 导入。
- `locale.ts` 的层级：顶层先放 `title`，再放 `common`（取消、关闭、重试、加载中这类多处共用的按钮和状态），然后按界面区域分组（如 `ssh`、`port`、`provider`），最后是 `errors`。与服务端代码对应的映射表（`errors`、服务端返回的提示码）单独成组，键与代码一一对应，用 `satisfies Record<…, string>` 约束。只有一个键的分组并回上一层，除非它和同级的界面区域分组并列（如每个标签页一组）；同一个词只定义一次，各处引用 `common`；分组最多两层。
- 组件里不出现界面字符串。界面语言跟随宿主：`inject` 声明 `'locale'`，`apply` 开头调用 `bindLocale(ctx.locale)`，每个 slot 的视图用 `localized(View)` 包一层，宿主切换语言时立即重新渲染。`locale.ts` 末尾的这段语言绑定代码各插件相同。不要在模块顶层用 `text` 生成常量（选项列表、默认对象），放到渲染时的函数里。`toLocaleString()` 和 `Intl.*` 都传 `document.documentElement.lang || undefined`。
- 中英文成对修改，意思、结构、占位符一致。
- 中文用全角标点；中文与英文、数字之间加空格（“重启 DSH”“共 3 个”）；称呼用“你”；不用感叹号，不道歉。引用界面名称用“”，导航路径写成“设置 → <分区名>”。
- 英文用句首大写（“Open in browser”）；完整句子加句号，标签、按钮、占位符、Toast 和短语状态不加。
- 中文句号按位置决定：对话框正文和成段的说明以“。”结尾；标题、标签、按钮、状态、提示浮层、占位符、Toast、设置项下的一行说明、错误和校验提示不加。不加句号的位置只写一句话，两层意思用逗号或分号连接（“端口不可用，请更换”），同一位置轮流显示的文字要么都加、要么都不加。状态和标题用短语，不放完整的错误句子。
- 不用 emoji 和装饰符号，不用“·”拼接两句话。一行里并列的元信息可以用“ · ”分隔（宿主的写法，如“PID 123 · 80 MB”）。数值范围写成“1024 到 65535 之间”，不用“–”“~”。
- 省略号用 `…`：进行中的状态、会打开对话框的菜单项、搜索占位符带省略号，持续状态和 aria 标签不带。按钮和短状态用“保存中…”“加载中…”/ “Saving…”“Loading…”，较长的过程用“正在安装 DSH…”。
- 错误提示先说发生了什么，再说怎么办：“无法读取设置，请重试。”/ “Could not read the settings. Try again.”。带原因时用冒号：“启用失败：{reason}”/ “Could not enable: {reason}”。英文不用 “Failed to …”“Unable to …”“Please”。
- 确认弹窗：标题是问句（“移除设备？”/ “Remove device?”），正文一两句说后果，确认按钮重复动作动词（“移除”/ “Remove”），不写“确认”“是”。
- 用词与宿主一致：取消 Cancel、保存 Save、重试 Retry、复制 Copy、删除 Delete（销毁数据）、移除 Remove（从列表拿掉）、启用 / 停用 Enable / Disable（不说“禁用”）、登录 / 退出登录 Sign in / Sign out、重启 Restart、设置 Settings、插件 plugin、会话 session、工作区 workspace、本机 this computer、远程设备 device（不说“远端”）、登录令牌 token（中文不写 “Token”）、密钥 key / API key。界面里产品叫 “DSH”，指桌面应用时说“桌面端”/ “the desktop app”。
- 用户界面不出现开发者用语（端点、轮询、快照、payload）。文字要放得进 240px 宽的侧边栏和窄窗口。
- `locale/*.json` 的 `meta.title` 是名词短语，不加标点；`meta.description` 是一句话，以句号结尾，中文以动词或状语开头。
- README 在 `.github/README.md`，结构固定：一级标题（中文 `title`）、与中文 `description` 一致的一句话、`## 安装`、`## 使用`、需要时的专题小节、`## 开发`。文案规则同上。

### 测试与验证

- 用 Node 自带的 `node:test`，文件名 `test/<主题>.test.mjs`，加载 `dist/` 里的构建产物，测试真正发布的代码。
- 测试名是描述行为的英文陈述句，例如 “a slow reading hands back the previous value”。
- 服务端通过伪造的宿主上下文取得注册的路由，用 `Request` 调用。客户端在 `vm` 沙箱中用伪造的 `window`、`document`、`fetch` 运行，`document.baseURI` 设成带前缀的地址（如 `http://localhost/dsh/`），让绕过前缀的请求失败。
- 修复一个问题，就补一个会因它失败的断言。
- 界面改动要看过渲染结果才算验证：在真实的 DSH 里看，或用宿主主题 CSS 搭预览页量尺寸。

### 发布与安装

- 本地打包：`npm pack --pack-destination artifacts`，产物不提交。旧的安装包用完就删，`artifacts/` 里不要留着版本号不同的一串包。
- 装进本机 DSH 会改动用户的配置，先问用户。同一路径、同一版本的安装包重新安装时 `add` 和 `update` 都不会生效，需要先 `remove` 再 `add`。插件带有修改宿主配置的补丁时，移除会连带撤销那部分配置，更要先确认。装完需要用户重启 DSH。

### 发布前审查

发布前按顺序逐项检查，任何一项不通过都不发布。结果连同没有验证到的部分一起报告给用户。

1. **版本号**
   - 用 `npm view <包名> versions` 和 `git tag` 查出已发布的版本，按“版本号”一节判断工作区的版本：本次发布要么只升一级，要么还没升；按改动性质决定升修订号还是次版本号。
   - `package.json` 与 `package-lock.json` 的两处根包版本一致；依赖版本和 `engines.dsh` 没有被顺手改动。
   - `engines.dsh` 列出的每个 DSH 版本都实际跑过检查、看过界面。
2. **检查与测试**
   - `npm run check` 通过；有额外测试（如浏览器、真实 DSH 测试）的，跑过或在报告里说明没跑。
   - `npm pack --dry-run` 里只有 `dist`、`icon.png`、`locale`、`cordis.patch.yml`、`package.json` 和“本插件”一节声明的额外文件；`dist` 里有第三方许可证汇总（如有捆绑依赖）。
3. **文案**
   - 按“文案”一节过一遍 `locale.ts`、`locale/*.json`、README 和服务端返回给用户的文字。
   - 搜一遍不该出现的符号：`·`（只允许用来分隔一行里的元信息）、`–`、`—`、`~`、`...`、`!`/`！`、emoji、装饰线；中文里的半角标点；中英文之间缺空格。
   - 同一位置轮流显示的文字句号一致；状态和标题是短语；用词符合词表（令牌、停用、远程、Could not）。
   - `locale.ts` 的层级符合“文案”一节；没有未使用的键；zh 与 en 结构一致。
   - README 的安装、使用说明与当前界面和行为一致。
4. **代码与文件**
   - 文件名、目录结构和拆分符合“工程结构”一节：没有只有一个使用方、30 行左右以内却单独成文件的代码，也没有把不相干的职责塞进一个过长的文件。
   - 没有未被引用的文件、组件、导出、样式类和类型声明；没有调试输出、注释掉的代码和修改记录式注释。
   - 删除临时文件、旧的安装包和一次性脚本；`.gitignore` 覆盖构建和打包产物。
5. **界面**
   - 只用宿主组件和样式变量，符合“界面”一节的样式规则；字号凑得上字体变量就用变量。
   - 在浅色和深色、宽窗口和窄窗口、侧边栏展开和收起下都看过实际渲染；加载、空、错误、只读状态都看过。
   - 依赖宿主 DOM 的写法（`:has()`、读取宿主 CSS 模块）在当前 DSH 版本上确认仍然生效。
