# 单点登录

通过 OpenID Connect 在浏览器中登录 DSH，按邮箱管理访问权限。

## 安装

在 DSH 的“插件 → 添加插件”中输入 `@dsh-awesome/dsh-sso-login`。也可以用运行 DSH Web 的账号执行以下命令，保持 `DSH_HOME` 一致。桌面端的用法见“在桌面端使用”。

```sh
dsh plugin --profile web add @dsh-awesome/dsh-sso-login
```

支持 DSH 0.3.0-rc.2、0.3.0-rc.3 和 0.3.0-rc.4。建议使用专用的非 root 账号运行 DSH，所有获准登录的用户都能以该账号的权限操作文件和执行命令。

单点登录需要 HTTPS。HTTP 仅允许监听 `127.0.0.1` 或 `::1`，由反向代理提供 HTTPS。也可以用 `--tls-cert` 和 `--tls-key` 直接启用。

```sh
dsh web --no-open --host 127.0.0.1 --port 3080 \
  --public-url https://dsh.example.org/ --trusted-host dsh.example.org
```

将 `dsh.example.org` 换成实际域名，使用站点根路径。反向代理需保留 Host 和 Cookie，转发 WebSocket 和所有路径，避免在日志中记录登录令牌和回调参数。使用 Caddy 时，站点配置如下。

```caddyfile
dsh.example.org {
    reverse_proxy 127.0.0.1:3080
}
```

在 DSH Web 上，插件会关闭二维码登录和设备配对。

## 使用

1. 在身份服务中创建机密 Web 客户端，启用授权码模式和 PKCE S256，请求 `openid profile email`。支持 `client_secret_basic` 和 `client_secret_post`。
2. 用启动链接登录 DSH，在“设置 → 单点登录”中复制回调地址（如 `https://dsh.example.org/oauth2/callback`），登记到身份服务。
3. 点击“配置”，填写 Issuer URL、Client ID、Client Secret 和管理员邮箱。保存后开启“启用单点登录”。
4. 在无痕窗口打开 DSH Web，用管理员邮箱验证登录。确认无误后可在该窗口开启“停用令牌登录”，已有的令牌连接会断开，启动链接和 `/connect` 随之失效。

- **授权邮箱** 点击“添加”授权其他用户，最多 100 个，忽略大小写。移除邮箱后，该用户的会话立即失效。身份服务需返回已验证的邮箱（`email_verified: true`）。
- **修改设置** 只有令牌用户和管理员可以修改。修改 Issuer URL 或 Client ID 时需重新填写 Client Secret，更换凭据会断开其他单点登录会话。
- **会话** 8 小时后或 DSH 重启时失效。访问 `/oauth2/sign_out` 并确认即可退出，不会退出身份服务。停用身份服务账号不会立即断开 DSH，需要立即撤销时请移除对应邮箱。

所有获准登录的用户都拥有实例所有者权限，共享工作区和会话。请只添加你信任的用户。

## 在对话中管理单点登录

让 AI 用 `sso_login` 查看配置、管理授权邮箱、配置身份服务或修改桌面端公开地址。点击“查看单点登录请求”核对操作，管理员或令牌用户可在两分钟内确认。Client Secret 只在 DSH 中填写，切勿发到对话里。

外部 MCP 客户端使用 Streamable HTTP，路径为 `/api/dsh-sso-login/mcp`，请求头为 `X-DSH-SSO-Login: 1`。需要管理权限，操作直接生效。首次配置或更换身份服务请在 DSH 中完成。

## 在桌面端使用

桌面端需要同时安装“网页桥接”，单点登录只用于通过公开地址打开的浏览器。桌面窗口和本机地址仍用原来的登录方式，令牌登录始终保留。

1. 在桌面端打开“设置 → 单点登录”。点击“安装”即可安装并启用网页桥接。已安装但停用时，点击“启用”。如有重启提示，请重启 DSH 后回到这里。
2. 在“设置 → 网页桥接”中查看端口，配置反向代理，将 HTTPS 域名转发到该端口。
3. 在“设置 → 单点登录”的“公开地址”中点击“编辑”，填写域名，如 `https://dsh.example.org`，保存后重启 DSH。
4. 在同一页面复制回调地址、配置身份服务并开启单点登录。用浏览器的无痕窗口打开公开地址，验证管理员邮箱可以登录。

开启单点登录期间不能修改公开地址。清空公开地址后使用网页桥接的地址，单点登录不可用。

如需在 profile 的 `cordis.patch.yml` 中给 `connection` 添加其他域名，只写 `config`，不写 `inject`，并用 `?.` 读取插件提供的地址：

```yaml
- id: connection
  config:
    trustedHosts: !!js "['other.example.org', ...ctx.webStartup.trustedHosts, ...(ctx.dshSsoAddress?.trustedHosts ?? [])]"
```

`inject` 由插件自己的补丁维护。在 profile 中写上 `dshSsoAddress` 后，插件没有加载时（例如升级 DSH 后插件还不支持新版本）DSH 将无法启动。

## 恢复访问与卸载

配置保存在 profile 下的 `dsh-sso-login/settings.json`，包含 Client Secret，权限为 `0600`。设置 `DSH_SSO_DIR` 可改用其他绝对路径。界面保存立即生效，手动修改文件后需重启。文件内容有误时 DSH 不会启动，并在启动输出中说明原因。

- **恢复令牌登录** 在“登录方式”中关闭“停用令牌登录”。无法登录时，先关闭公网入口并停止 Web，将 `settings.json` 中的 `disableToken` 改为 `false`，重启后使用新的启动链接。
- **强制单点登录** 如需在插件未加载时也关闭令牌登录，先验证单点登录，再给 `dsh web` 添加 `--patch /absolute/path/sso-only.patch.yml`，内容见[示例文件](../examples/sso-only.patch.yml)。恢复令牌登录前需去掉该参数并重启。
- **卸载** 关闭公网入口并停止 Web，去掉额外的 `--patch` 参数，运行 `dsh plugin --profile web remove @dsh-awesome/dsh-sso-login`，重启后恢复 DSH 默认登录。

## 开发

```sh
npm ci
npm run check
npm pack --pack-destination artifacts
```

打包后，设置 `DSH_CLI` 指向本机 `@deepseek-ai/dsh/lib/bin.js`，运行 `npm run test:dsh`。浏览器测试 `npm run test:browser` 还需 OpenSSL、Chrome 和 Playwright Core，可通过 `CHROME_PATH` 和 `PLAYWRIGHT_MODULE` 指定路径。
