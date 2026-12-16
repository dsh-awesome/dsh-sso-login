import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';

import { name } from '../shared';
import { loadSettings } from './config';
import type { Host } from './context';
import { createFlows } from './flows';
import { createManagement } from './management';
import { callback, loginError } from './oidc';
import { language, logout, page } from './pages';
import { cookie, createSessions, sessionCookie, sessionSeconds, setCookie, track } from './sessions';

export { name };
export const inject = ['profileContext', 'webStartup', 'webServer', 'connection', 'connection.authentication'];
const start = '/oauth2/start';

function redirect(res: ServerResponse, location: string) {
  res.writeHead(302, { Location: location });
  res.end();
}

export async function apply(ctx: Host) {
  if (ctx.profileContext.name !== 'web') {
    ctx.provide('dshSsoToken', {});
    return;
  }
  const settings = await loadSettings(ctx);
  const { origin, host } = settings.url;
  const flows = createFlows();
  const sessions = createSessions(ctx, host);
  const management = createManagement(ctx, settings, sessions, flows);

  ctx.effect(() => async () => {
    management.dispose();
    flows.clear();
    await sessions.dispose();
  });
  ctx.on('webserver/entry-url', (_base, entries) => {
    if (management.provider) entries.push({ label: 'dsh sso', url: origin + '/', open: true });
  });

  ctx.on('webserver/upgrade', async (req, socket, _head, peer, next) => {
    const session = sessions.lookup(req.headers);
    if (management.active && !session && management.tokenEnabled && peer) return next();
    if (
      !management.active ||
      !session ||
      (peer && peer !== session.peer) ||
      (req.headers.origin !== undefined && req.headers.origin !== origin)
    ) {
      socket.destroy();
      return;
    }
    track(session, socket);
    await next();
  });

  // DSH rejects cross-site requests before anonymous route handlers. Handle only the
  // login navigation here and send normal traffic through DSH's own admission checks.
  ctx.on(
    'webserver/request',
    async (req, res, next) => {
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      const fail = (code: number) => {
        res.writeHead(code);
        res.end();
      };

      const { headers, method } = req;
      const target = req.url ?? '';
      if (
        !management.active ||
        (settings.advertised && headers.host !== host) ||
        !target.startsWith('/') ||
        target.startsWith('//') ||
        target.includes('\\') ||
        target.includes('#') ||
        (settings.advertised && headers.origin !== undefined && headers.origin !== origin)
      )
        return fail(403);
      const url = new URL(target, origin);
      const path = url.pathname;
      const home = path === '/' || path === '/index.html';
      if (url.origin !== origin) return fail(403);
      const navigation = method === 'GET' && (!headers['sec-fetch-mode'] || headers['sec-fetch-mode'] === 'navigate');
      const lang = language(headers['accept-language'], path === logout ? url.searchParams.get('lang') : null);
      if ((home && url.searchParams.has('token')) || path === '/connect') {
        if (management.tokenEnabled) return next();
        return navigation ? page(res, lang, 403, 'oldLink') : fail(403);
      }
      if (
        headers['sec-fetch-site'] === 'cross-site' &&
        !(navigation && (home || path === start || path === callback))
      ) {
        return fail(403);
      }
      const provider = management.provider;
      const session = sessions.lookup(headers);
      const token =
        !session &&
        management.tokenEnabled &&
        (home || path === logout) &&
        ctx.connection.authentication.authenticate(req).peer;
      if (path === logout) {
        if (method === 'GET') return page(res, lang, 200, session || token ? 'confirm' : 'signedOut');
        const source = settings.advertised ? origin : ctx.webServer.protocol + '//' + headers.host;
        if (method !== 'POST' || headers.origin !== source) return fail(403);
        const cookies = [setCookie(sessionCookie, '', 0), ...flows.cancel(headers)];
        // Only expire DSH's browser cookie for this listener. Other DSH ports are independent.
        const audience = new URL(ctx.webServer.protocol + '//' + headers.host);
        const secure = audience.protocol === 'https:';
        const native =
          'dsh-auth-' +
          createHash('sha256')
            .update(secure ? audience.origin : audience.host)
            .digest('base64url');
        if (cookie(headers, native))
          cookies.push(native + '=; Path=/; HttpOnly; Max-Age=0' + (source.startsWith('https:') ? '; Secure' : ''));
        res.setHeader('Set-Cookie', cookies);
        await sessions.revoke(cookie(headers, sessionCookie));
        return page(res, lang, 200, 'signedOut');
      }
      if (!provider && (path === start || path === callback)) return fail(404);
      if (provider && path === start) {
        if (!navigation) return fail(403);
        if (session) return redirect(res, '/');
        try {
          const { flow, location } = await provider.start();
          if (!management.active || res.destroyed || management.provider !== provider)
            return page(res, lang, 503, 'session');
          const binding = flows.begin(headers, flow);
          if (!binding) return page(res, lang, 429, 'busy');
          res.setHeader('Set-Cookie', binding);
          return redirect(res, location);
        } catch {
          ctx.logger?.warn(name + ': OIDC discovery or authorization request failed');
          return page(res, lang, 503, 'unavailable');
        }
      }

      if (provider && path === callback) {
        if (!navigation) return fail(403);
        const attempt = flows.claim(headers, url);
        if (!attempt) return page(res, lang, 403, 'expired');
        res.setHeader('Set-Cookie', attempt.clearCookie);
        const result = await provider.verify(attempt.flow, url).catch(loginError);
        if (!attempt.consume() || !management.active || res.destroyed) return page(res, lang, 403, 'expired');
        if (typeof result === 'string') {
          if (result !== 'cancelled') ctx.logger?.warn(name + ': OIDC callback ' + result);
          return page(res, lang, result === 'unavailable' ? 503 : 403, result);
        }
        if (!result) return page(res, lang, 403, 'denied');
        if (!session && !attempt.flow.signedIn) {
          try {
            res.setHeader('Set-Cookie', [
              attempt.clearCookie,
              setCookie(sessionCookie, sessions.issue(result.email), sessionSeconds),
            ]);
          } catch {
            ctx.logger?.warn(name + ': failed to create a DSH session');
            return page(res, lang, 503, 'session');
          }
        }
        attempt.signedIn();
        return page(res, lang, 200, 'signedIn');
      }

      if (!session) {
        if (home && navigation && !token) return provider ? redirect(res, start) : page(res, lang, 401, 'token');
        if (management.tokenEnabled) return next();
        return fail(401);
      }
      track(session, res);
      await next();
    },
    { prepend: true },
  );
}
