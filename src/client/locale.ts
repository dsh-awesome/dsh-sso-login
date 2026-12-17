import * as React from 'react';

import { meta as enMeta } from '../../locale/en.json';
import { meta as zhMeta } from '../../locale/zh.json';
import type { SaveError } from '../shared';
import type { ClientContext } from './context';

const zh = {
  title: zhMeta.title,

  common: {
    loading: '加载中…',
    reload: '重新加载',
    close: '关闭',
    cancel: '取消',
    save: '保存',
    saved: '已保存',
    copied: '已复制',
    retry: '重试',
  },

  adminOnly: '仅管理员可修改单点登录设置',

  provider: {
    title: '身份服务',
    issuer: 'Issuer URL',
    clientId: 'Client ID',
    secret: 'Client Secret',
    callback: '回调地址',
    copy: '复制回调地址',
    configure: '配置',
    setupTitle: '配置身份服务',
    edit: '编辑',
    editTitle: '编辑身份服务',
    adminEmail: '管理员邮箱',
    enterSecret: '输入 Client Secret',
    reenterSecret: '重新输入 Client Secret',
    newSecret: '输入新的 Client Secret',
  },

  methods: {
    title: '登录方式',
    enable: '启用单点登录',
    setup: '请先配置身份服务',
    disableToken: '停用令牌登录',
    disconnect: '开启后，启动链接将失效，已有的令牌连接将断开',
  },

  users: {
    title: '授权邮箱',
    admin: '管理员',
    email: '邮箱地址',
    add: '添加',
    addTitle: '添加邮箱',
    removeTitle: '移除邮箱？',
    removeLabel: (email: string) => `移除 ${email}`,
    remove: '移除',
    revoke: (email: string) => `移除 ${email} 将立即结束其所有登录会话。`,
    duplicate: '该邮箱已获授权',
    invalidEmail: '请输入完整的邮箱地址',
  },

  errors: {
    https: '请为 DSH Web 配置 HTTPS 公开地址和受信任的主机',
    loginRequired: '请先用管理员邮箱完成单点登录',
    invalid: '请检查 Issuer URL、Client ID 和邮箱地址',
    provider: '无法验证身份服务，请检查 OpenID 配置',
    secret: '修改 Issuer URL 或 Client ID 后，请重新输入 Client Secret',
    conflict: '设置已更改，请重新加载',
    forbidden: '无权修改设置，请重新登录',
    write: '保存失败，请检查配置目录的写入权限',
    network: '无法连接 DSH，请重试',
  } satisfies Record<SaveError, string>,
};

const en: typeof zh = {
  title: enMeta.title,

  common: {
    loading: 'Loading…',
    reload: 'Reload',
    close: 'Close',
    cancel: 'Cancel',
    save: 'Save',
    saved: 'Saved',
    copied: 'Copied',
    retry: 'Retry',
  },

  adminOnly: 'Only administrators can change single sign-on settings.',

  provider: {
    title: 'Identity provider',
    issuer: 'Issuer URL',
    clientId: 'Client ID',
    secret: 'Client Secret',
    callback: 'Callback URL',
    copy: 'Copy callback URL',
    configure: 'Configure',
    setupTitle: 'Set up identity provider',
    edit: 'Edit',
    editTitle: 'Edit identity provider',
    adminEmail: 'Administrator email',
    enterSecret: 'Enter the Client Secret',
    reenterSecret: 'Re-enter the Client Secret',
    newSecret: 'Enter a new Client Secret',
  },

  methods: {
    title: 'Sign-in methods',
    enable: 'Enable single sign-on',
    setup: 'Set up the identity provider first.',
    disableToken: 'Disable token sign-in',
    disconnect: 'When on, the startup link stops working and existing token connections close.',
  },

  users: {
    title: 'Allowed email addresses',
    admin: 'Administrator',
    email: 'Email address',
    add: 'Add',
    addTitle: 'Add email address',
    removeTitle: 'Remove email address?',
    removeLabel: (email) => `Remove ${email}`,
    remove: 'Remove',
    revoke: (email) => `Removing ${email} immediately ends all their sign-in sessions.`,
    duplicate: 'This email address is already allowed.',
    invalidEmail: 'Enter a valid email address.',
  },

  errors: {
    https: 'Set an HTTPS public URL and trusted host for DSH Web.',
    loginRequired: 'Sign in with the administrator email through single sign-on first.',
    invalid: 'Check the Issuer URL, Client ID and email addresses.',
    provider: 'Could not verify the identity provider. Check its OpenID configuration.',
    secret: 'Re-enter the Client Secret after changing the Issuer URL or Client ID.',
    conflict: 'Settings changed. Reload to continue.',
    forbidden: 'You cannot change these settings. Sign in again.',
    write: 'Could not save. Check the configuration directory permissions.',
    network: 'Could not reach DSH. Try again.',
  },
};

type Locale = ClientContext['locale'];

const select = (language: string) => (language.startsWith('zh') ? zh : en);
let source: Locale | undefined;

// Reassigned when the host language changes; modules read it at render time.
export let text = select(document.documentElement.lang);

export function bindLocale(locale: Locale) {
  source = locale;
  current();
  // Slot labels read `text` outside React, so keep it current even when no view re-renders.
  locale.subscribe(current);
}

function current() {
  if (source) text = select(source.getSnapshot().active);
  return text;
}

function subscribe(notify: () => void) {
  return source ? source.subscribe(notify) : () => {};
}

/** Re-renders a slot view when the host language changes. */
export function localized<P extends object>(View: React.ComponentType<P>) {
  return function Localized(props: P) {
    React.useSyncExternalStore(subscribe, current);
    return React.createElement(View, props);
  };
}
