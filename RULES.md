# 单点登录项目规则

遵循 [AGENTS.md](./AGENTS.md)。通过 OpenID Connect 在浏览器中登录 DSH 并按邮箱管理访问权限，用于 DSH Web 及安装网页桥接的桌面端。安全约束优先于便利。

## 基本信息

- 包名：`@dsh-awesome/dsh-sso-login`。
- 入口：`settings.section` 与 `settings.section.icon`（“设置 → 单点登录”，`order`：浏览器 `25`、桌面端 `27`）；服务端钩子 `webserver/request`（`prepend`）、`webserver/upgrade`，Web profile 另有 `webserver/entry-url`。桌面端仅在读取设置返回 404 时查 `remote.pluginManager`，用户点击后再安装或启用网页桥接。
- 存储：配置与桌面端公开地址存于 `<profile>/dsh-sso-login/{settings.json,address.json}`（可用 `DSH_SSO_DIR` 指定绝对路径），`settings.json` 以 `0600` 原子写入且须包含位于授权名单内的管理员邮箱，否则拒绝启动。
- 捆绑依赖与额外文件：捆绑 `openid-client`（含 `oauth4webapi`、`jose`），许可证汇总到 `dist/THIRD-PARTY-NOTICES.txt`；`files` 额外包含 `examples/sso-only.patch.yml`（须与 README 一致）；`test/{harness,provider,mock-fetch}.mjs` 为测试辅助模块。

## 接口与协议

- HTTP 路由：`/api/dsh-sso-login/settings`，桌面端另有仅 `POST` 的 `/api/dsh-sso-login/address`；修改须带 `X-DSH-SSO-Login: 1` 且请求者为令牌用户或管理员。
- 对外登录路径（不可改名）：`/oauth2/start`、`/oauth2/callback`、`/oauth2/sign_out`。
- 宿主配置补丁：`cordis.patch.yml` 向 `authentication-token` 注入 `dshSsoToken`、向 `connection` 注入 `dshSsoAddress`（将桌面端公开地址主机加入 `trustedHosts`），并在 Web profile 停用 `remote-connection`。顶层仅注入 `profileContext` 与 `webStartup`，提供服务后再 `ctx.inject` 等待 `webServer` 和 `connection`；Web profile 等待前校验 `settings.json`，桌面端先提供服务且 `address.json` 异常时视为未保存。用户 profile 补丁覆写 `connection` 时只写 `config`（并用 `?.` 读 `ctx.dshSsoAddress`）、不写 `inject`，防止插件未加载时 DSH 启动失败。改动补丁须说明插件未加载时的影响。
- 智能体与 MCP：`sso_login` 须由管理员或令牌用户在 DSH 内 2 分钟内确认，Client Secret 只在 DSH 中填写；外部 MCP 路径 `/api/dsh-sso-login/mcp` 须管理权限与 `X-DSH-SSO-Login: 1`（直接生效），首次配置或更换身份服务须在 DSH 内完成。

## 实现约束

- 桌面端仅在网页桥接提供 `dshWebBridge` 时运行；公开地址须为不带路径的 HTTPS 地址，修改重启后生效，开启单点登录期间不可修改。仅拦 Host 等于公开地址的请求，回环与桌面窗口保持 DSH 登录且始终保留令牌登录。
- 会话 Cookie 必须带 `__Host-` 前缀、`Secure`、`HttpOnly`、`SameSite=Strict`，8 小时过期且重启 DSH 失效；改动前须说明安全影响。
- 秘密数据（Client Secret、令牌、授权码、回调参数、会话标识）不入日志、错误信息或界面。
- 服务端未登录页（`src/server/{pages.ts,login.css,login-locales.ts}`）不加载宿主 CSS 与客户端代码，文案独立放 `login-locales.ts`（遵循同套文案规则），样式用 `light-dark()` 适配深色模式，数值取宿主对应值；`src/types/styles.d.ts` 声明 CSS 文本导入。

## 测试与发布

- 改动登录、会话、授权名单或设置接口时，在 `test/login.test.mjs` 补断言，并运行额外测试脚本：
  - `npm run test:dsh`（需设置 `DSH_CLI` 指向 `@deepseek-ai/dsh/lib/bin.js`）。
  - `npm run test:browser`（另需 OpenSSL、Chrome、Playwright Core，可用 `CHROME_PATH`、`PLAYWRIGHT_MODULE` 指定）。
