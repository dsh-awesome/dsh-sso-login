import { meta as enMeta } from '../../locale/en.json';
import { meta as zhMeta } from '../../locale/zh.json';

const zh = {
  title: zhMeta.title,
  loading: '加载中…',
  reload: '重新加载',
  close: '关闭',
  cancel: '取消',
  save: '保存',
  saved: '已保存',
  adminOnly: '仅管理员可修改单点登录设置',
  external: '由服务器管理。请将 DSH_SSO_ADMIN 设为已授权邮箱并重启 DSH 后再编辑。',

  providerTitle: '身份服务',
  callback: '回调地址',
  configure: '配置',
  configureProvider: '配置身份服务',
  edit: '编辑',
  editProvider: '编辑身份服务',
  adminEmail: '管理员邮箱',
  enterSecret: '请输入客户端密钥',
  reenterSecret: '请重新输入客户端密钥',
  secretHint: '如需更换，请输入新密钥',

  methods: '登录方式',
  enable: '启用单点登录',
  setup: '请先配置身份服务',
  auto: '未登录时，DSH Web 会自动跳转到身份服务',
  disableToken: '禁用 Token 登录',
  tokenHint: '开启后，启动链接将失效，已有 Token 连接将断开',
  ssoOnly: '仅允许单点登录，关闭后可恢复 Token 登录',

  emailsTitle: '授权邮箱',
  admin: '管理员',
  email: '邮箱地址',
  add: '添加',
  addUser: '添加用户',
  removeUser: '移除用户',
  remove: (email: string) => `移除 ${email}`,
  confirm: '确认移除',
  revoke: (email: string) => `移除 ${email} 将立即结束其所有登录会话。`,
  duplicate: '该邮箱已获授权',
  invalidEmail: '请输入完整的邮箱地址',

  errors: {
    https: '请为 DSH Web 配置 HTTPS 公开地址和受信任的主机',
    loginRequired: '请先用管理员邮箱完成单点登录',
    invalid: '请检查 Issuer URL、Client ID 和邮箱地址',
    provider: '无法验证身份服务，请检查 OpenID 配置',
    secret: '修改 Issuer URL 或 Client ID 后，请重新输入密钥',
    conflict: '设置已更改，请重新加载',
    forbidden: '无权修改设置，请重新登录',
    write: '保存失败，请检查配置目录的写入权限',
    network: '无法连接 DSH，请重试',
  },
};

export type Text = typeof zh;

const en: Text = {
  title: enMeta.title,
  loading: 'Loading…',
  reload: 'Reload',
  close: 'Close',
  cancel: 'Cancel',
  save: 'Save',
  saved: 'Saved',
  adminOnly: 'Only administrators can change single sign-on settings',
  external: 'Managed by the server. Set DSH_SSO_ADMIN to an allowed email address and restart DSH to edit here.',

  providerTitle: 'Identity provider',
  callback: 'Callback URL',
  configure: 'Configure',
  configureProvider: 'Set up identity provider',
  edit: 'Edit',
  editProvider: 'Edit identity provider',
  adminEmail: 'Administrator email',
  enterSecret: 'Enter the client secret',
  reenterSecret: 'Re-enter the client secret',
  secretHint: 'Enter a new secret to replace the current one',

  methods: 'Sign-in methods',
  enable: 'Enable single sign-on',
  setup: 'Set up the identity provider first',
  auto: 'Signed-out visitors go directly to the identity provider',
  disableToken: 'Disable token sign-in',
  tokenHint: 'The startup link will expire and existing token connections will close',
  ssoOnly: 'Only single sign-on is available. Turn this off to allow token sign-in.',

  emailsTitle: 'Allowed email addresses',
  admin: 'Administrator',
  email: 'Email address',
  add: 'Add',
  addUser: 'Add user',
  removeUser: 'Remove user',
  remove: (email) => `Remove ${email}`,
  confirm: 'Confirm removal',
  revoke: (email) => `Removing ${email} immediately ends all their sign-in sessions.`,
  duplicate: 'This email address is already allowed',
  invalidEmail: 'Enter a valid email address',

  errors: {
    https: 'Set an HTTPS public URL and trusted host for DSH Web',
    loginRequired: 'Sign in with the administrator email through SSO first',
    invalid: 'Check the issuer URL, client ID and email addresses',
    provider: 'Cannot verify the identity provider. Check its OpenID configuration.',
    secret: 'Re-enter the secret after changing the issuer URL or client ID',
    conflict: 'Settings changed. Reload to continue.',
    forbidden: 'You cannot change these settings. Sign in again.',
    write: 'Cannot save. Check the configuration directory permissions.',
    network: 'Cannot reach DSH. Try again.',
  },
};

export function getText(language: string) {
  return language.startsWith('zh') ? zh : en;
}
