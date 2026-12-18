const en = {
  confirm: [
    'Sign out of DSH?',
    'This will disconnect all DSH tabs in this browser. You’ll stay signed in to your identity provider.',
  ],
  signedOut: ['Signed out of DSH', 'Your identity provider may sign you back in automatically.'],
  signedIn: ['Signed in', 'Opening your DSH workspace…'],
  expired: ['Sign-in link expired', 'Start again in this browser and complete sign-in within five minutes.'],
  cancelled: ['Sign-in cancelled', 'You can start again when you’re ready.'],
  denied: ['Access denied', 'Use a verified email address approved by the DSH administrator.'],
  invalid: ['Could not verify sign-in', 'Try again. If the problem continues, contact the DSH administrator.'],
  unavailable: ['Sign-in unavailable', 'Could not reach the identity provider. Try again in a few minutes.'],
  busy: ['Too many sign-in attempts', 'Finish signing in on another tab or try again in five minutes.'],
  session: ['Could not start a session', 'Try again later or contact the DSH administrator.'],
  oldLink: ['This link is unavailable', 'Open the DSH home page to sign in with single sign-on.'],
  confirmAction: 'Sign out',
  cancel: 'Cancel',
  enter: 'Open DSH',
  signIn: 'Sign in again',
  home: 'Back to DSH',
  retry: 'Retry',
};

const zh: typeof en = {
  confirm: ['退出 DSH？', '当前浏览器中的 DSH 标签页将断开连接，身份服务仍保持登录。'],
  signedOut: ['已退出 DSH', '再次打开 DSH 时，身份服务可能会自动登录。'],
  signedIn: ['登录成功', '正在打开 DSH 工作区…'],
  expired: ['登录链接已失效', '请在当前浏览器重新登录，并在 5 分钟内完成授权。'],
  cancelled: ['已取消登录', '你可以随时重新登录 DSH。'],
  denied: ['没有访问权限', '请使用已验证且经 DSH 管理员授权的邮箱登录。'],
  invalid: ['无法验证登录信息', '请再试一次，如果仍无法登录，请联系 DSH 管理员。'],
  unavailable: ['暂时无法登录', '无法连接身份服务，请稍后重试。'],
  busy: ['登录请求过多', '请在其他标签页完成登录，或在 5 分钟后重试。'],
  session: ['无法创建会话', '请稍后重试，或联系 DSH 管理员。'],
  oldLink: ['链接不可用', '请从 DSH 首页使用单点登录。'],
  confirmAction: '退出登录',
  cancel: '取消',
  enter: '进入 DSH',
  signIn: '重新登录',
  home: '返回 DSH',
  retry: '重试',
};

export const loginLocales = { en, zh };
