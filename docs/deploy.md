# 部署单点登录

支持 DSH Web 0.3.0-rc.2 和 0.3.0-rc.3。请使用专用的非 root 账号运行 DSH。所有获准登录的用户都能以该账号的权限操作文件和执行命令。

已有 oneclick 部署请先阅读[迁移说明](#从-oneclick-迁移)。

## 安装

服务器需安装 DSH CLI 和 pnpm。请用运行 DSH Web 的账号安装插件，保持 `DSH_HOME` 一致。

```sh
dsh plugin --profile web add @dsh-awesome/dsh-sso-login
```

离线安装可从 [GitHub Releases](https://github.com/dsh-awesome/dsh-sso-login/releases) 下载安装包，改用以下命令。

```sh
dsh plugin --profile web add --offline /absolute/path/dsh-awesome-dsh-sso-login-0.1.0.tgz
```

## 启动 DSH Web

```sh
dsh web --no-open --host 127.0.0.1 --port 3080 \
  --public-url https://dsh.example.org/ --trusted-host dsh.example.org
```

将 `dsh.example.org` 换成实际域名，使用站点根路径。反向代理需保留 Host 和 Cookie，转发 WebSocket 和所有路径，包括 `/oauth2/*`。避免在日志中记录 Token 和回调参数。

使用 Caddy 时，站点配置如下。

```caddyfile
dsh.example.org {
    reverse_proxy 127.0.0.1:3080
}
```

HTTP 仅允许监听 `127.0.0.1` 或 `::1`。也可以用 `--tls-cert` 和 `--tls-key` 直接启用 HTTPS。

插件会关闭 Web 端的二维码登录和设备配对。若同时使用「网页桥接」，请使用 0.1.1 或更新版本。

## 配置身份服务

1. 在身份服务中创建机密 Web 客户端，启用授权码模式和 PKCE S256，请求 `openid profile email`。支持 `client_secret_basic` 和 `client_secret_post`。
2. 用 DSH 启动时显示的 Token 链接登录，在「设置 → 单点登录」中复制回调地址（如 `https://dsh.example.org/oauth2/callback`），登记到身份服务。
3. 点击「配置」，填写 Issuer URL、Client ID、Client Secret 和管理员邮箱。保存后开启「启用单点登录」。
4. 在无痕窗口打开 DSH Web 首页，用管理员邮箱验证登录。需要仅允许单点登录时，在该窗口开启「禁用 Token 登录」。已有 Token 连接会断开，启动链接和 `/connect` 将失效。

只有 Token 用户和管理员可以修改设置。授权名单最多包含 100 个邮箱，忽略大小写。身份服务需在 ID Token 或 UserInfo 中返回已验证的邮箱（`email_verified: true`）。

修改 Issuer URL 或 Client ID 时需重新填写密钥。更换身份服务凭据会断开其他单点登录会话。单点登录会话在 8 小时后或 DSH 重启时失效。退出 DSH 不会退出身份服务，停用身份服务账号也不会立即断开 DSH 连接。需要立即撤销访问时，请移除对应的授权邮箱。

## 从 oneclick 迁移

原版 oneclick 的启动脚本依赖 Token 链接，代理也会拦截 `/oauth2/*`。请使用独立的 `DSH_HOME`、端口和域名验证新部署，再切换流量。迁移后直接运行 `dsh web`，由插件处理登录。

设置 `DSH_SSO_DIR` 可指定配置目录的绝对路径。默认优先使用非空的 `/etc/dsh-sso`，否则使用 Web profile 下的 `dsh-sso-login` 目录。

没有 `settings.json` 时，插件可沿用以下四个文件。文件不全时拒绝访问。迁移后默认仅允许单点登录。

| 文件             | 内容                                                  |
| ---------------- | ----------------------------------------------------- |
| `provider.env`   | `OAUTH2_PROXY_OIDC_ISSUER_URL=https://id.example.org` |
| `client-id`      | Client ID                                             |
| `client-secret`  | Client Secret，不加引号                               |
| `allowed-emails` | 每行一个邮箱或用逗号分隔                              |

要在界面中编辑，先将 `DSH_SSO_ADMIN` 设为已授权邮箱并重启，再用该邮箱登录。首次保存会在同一目录生成 `settings.json`，原文件保留。此后插件优先读取 `settings.json`。

## 恢复访问与卸载

配置目录需允许服务账号写入，建议权限为 `0700`。`settings.json` 包含客户端密钥，权限为 `0600`。界面保存立即生效，手动修改文件后需重启。

- **恢复 Token 登录** 在「登录方式」中关闭「禁用 Token 登录」，再按需关闭单点登录。无法登录时，先关闭公网入口并停止 Web，将 `settings.json` 中的 `disableToken` 改为 `false`，重启后使用新的 Token 链接。
- **强制单点登录** 如需在插件未加载时也禁用原生登录，请先验证单点登录，再给 `dsh web` 添加 `--patch /absolute/path/sso-only.patch.yml`，使用[示例文件](../examples/sso-only.patch.yml)。恢复 Token 前需去掉该参数并重启。
- **卸载** 关闭公网入口并停止 Web，去掉额外的 `--patch` 参数，运行 `dsh plugin --profile web remove @dsh-awesome/dsh-sso-login`，重启后恢复 DSH 默认登录。

## 本地验证

运行 `npm run check` 后，设置 `DSH_CLI` 指向本机 `@deepseek-ai/dsh/lib/bin.js`。浏览器测试还需 OpenSSL、Chrome 和 Playwright Core，可通过 `CHROME_PATH` 和 `PLAYWRIGHT_MODULE` 指定路径。

```sh
mkdir -p artifacts
npm pack --pack-destination artifacts
npm run test:dsh
npm run test:browser
```
