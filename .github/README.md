# 单点登录

通过 OpenID Connect 在浏览器中登录 DSH，按邮箱管理访问权限。

## 安装

在 DSH 的“插件 → 添加插件”中输入 `@dsh-awesome/dsh-sso-login`；也可在服务器上用运行 DSH Web 的账号执行：

```sh
dsh plugin --profile web add @dsh-awesome/dsh-sso-login
```

前提条件（DSH Web）：

- 建议使用专用非 root 账号运行 DSH，所有获准登录的用户都拥有实例所有者权限，共享工作区和会话。
- 单点登录需要 HTTPS（使用根路径）。可用 `--tls-cert` / `--tls-key` 直接启用，或监听回环地址并由反向代理提供 HTTPS：

```sh
dsh web --no-open --host 127.0.0.1 --port 3080 \
  --public-url https://dsh.example.org/ --trusted-host dsh.example.org
```

Caddy 反向代理示例（反向代理需保留 Host、Cookie 并转发 WebSocket，避免日志记录令牌与回调参数）：

```caddyfile
dsh.example.org {
    reverse_proxy 127.0.0.1:3080
}
```

在 DSH Web 上，插件会关闭二维码登录与设备配对。

## 使用

### 配置与登录

1. 在身份服务中创建机密 Web 客户端，启用授权码模式与 PKCE S256，请求 `openid profile email`（支持 `client_secret_basic` / `client_secret_post`，须返回 `email_verified: true`）。
2. 在“设置 → 单点登录”中复制回调地址（如 `https://dsh.example.org/oauth2/callback`）并登记到身份服务。
3. 填写 Issuer URL、Client ID、Client Secret 和管理员邮箱，保存后开启“启用单点登录”。
4. 在无痕窗口用管理员邮箱验证登录；确认无误后再按需开启“停用令牌登录”（已有令牌连接会断开，启动链接失效）。

- **权限与授权**：最多添加 100 个授权邮箱（忽略大小写），仅管理员和令牌用户可修改设置。移除邮箱后该用户会话立即失效。
- **会话生命周期**：会话 8 小时后或重启 DSH 时失效；访问 `/oauth2/sign_out` 可退出 DSH（不会退出身份服务）。

### 在桌面端使用

桌面端需配合“网页桥接”使用，单点登录仅对公开地址的浏览器访问生效，桌面窗口与本机访问始终保留原有登录方式：

1. 打开“设置 → 单点登录”，按提示安装或启用“网页桥接”。
2. 在“设置 → 网页桥接”查看端口，并用反向代理将 HTTPS 域名转发到该端口。
3. 在“设置 → 单点登录”填写公开地址（如 `https://dsh.example.org`），保存后重启 DSH，再按上方步骤配置身份服务。

### 在对话与 MCP 中使用

在对话中可让 AI 使用 `sso_login` 查看配置、管理授权邮箱或修改公开地址（需管理员或令牌用户在 DSH 内确认；切勿把 Client Secret 发到对话里）。

外部 MCP 客户端可通过 Streamable HTTP 接入 `/api/dsh-sso-login/mcp`（需管理权限与请求头 `X-DSH-SSO-Login: 1`，操作直接生效；首次配置或更换身份服务须在 DSH 内完成）。

### 恢复访问与卸载

配置保存在 profile 下的 `dsh-sso-login/settings.json`（权限 `0600`，可用 `DSH_SSO_DIR` 指定绝对路径）。

- **恢复令牌登录**：无法登录时，先关闭公网入口并停止 DSH Web，将 `settings.json` 中的 `disableToken` 改为 `false` 后重启，使用新启动链接登录。
- **强制单点登录**：验证正常后，可为 `dsh web` 添加 `--patch /绝对路径/sso-only.patch.yml`（见[示例文件](../examples/sso-only.patch.yml)），确保插件未加载时也关闭令牌登录。
- **卸载**：关闭公网入口并停止 DSH Web，去掉额外的 `--patch` 参数，运行 `dsh plugin --profile web remove @dsh-awesome/dsh-sso-login` 后重启。

## 开发

```sh
npm ci
npm run check
npm pack --pack-destination artifacts
```

额外集成测试：设置 `DSH_CLI` 后可运行 `npm run test:dsh`；安装 OpenSSL、Chrome 和 Playwright Core 后可运行 `npm run test:browser`。
