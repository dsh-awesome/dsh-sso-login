import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';

import { loginLocales } from './login-locales';
import css from './login.css';

export const logout = '/oauth2/sign_out';

const hash = createHash('sha256').update(css).digest('base64');
const policy = `default-src 'none'; style-src 'sha256-${hash}'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
const actions = {
  token: 'home',
  confirm: 'confirmAction',
  signedOut: 'signIn',
  signedIn: 'enter',
  denied: 'signIn',
  expired: 'signIn',
  cancelled: 'signIn',
  invalid: 'retry',
  unavailable: 'retry',
  busy: 'retry',
  session: 'retry',
  oldLink: 'home',
} as const;

export function language(accept = '', preference?: string | null) {
  if (preference === 'zh' || preference === 'en') return preference;
  return /^zh(?:[-,;]|$)/i.test(accept.trim()) ? 'zh' : 'en';
}

// Only trusted translations and fixed paths are rendered. The anonymous page has no client boot data.
export function page(res: ServerResponse, lang: keyof typeof loginLocales, status: number, view: keyof typeof actions) {
  const t = loginLocales[lang];
  const [title, description] = t[view];
  const label = t[actions[view]];
  const controls =
    view === 'token'
      ? ''
      : view === 'confirm'
        ? `<form method="post" action="${logout}?lang=${lang}"><button type="submit">${label}</button></form><a href="/">${t.cancel}</a>`
        : `<a class="primary" href="/">${label}</a>`;
  // Break the cross-site redirect chain before requesting the app with the Strict cookie.
  const refresh = view === 'signedIn' ? '<meta http-equiv="refresh" content="0;url=/">' : '';
  // no-referrer would suppress the Origin required by our same-origin POST check.
  if (view === 'confirm') res.setHeader('Referrer-Policy', 'same-origin');
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': policy,
  });
  res.end(`<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title>${refresh}<style>${css}</style></head>
<body><main><section aria-labelledby="title">
<h1 id="title">${title}</h1><p>${description}</p>${controls}
</section></main></body></html>`);
}
