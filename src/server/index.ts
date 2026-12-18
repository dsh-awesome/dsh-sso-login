import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';

import { name } from '../shared';
import { addressFile, loadSettings, publicRoot, settingsDir } from './config';
import type { Host, Root } from './context';
import { createFlows } from './flows';
import { createManagement, type Desktop } from './management';
import { callback, loginError, logout, start } from './oidc';
import { language, page } from './pages';
import { cookie, createSessions, sessionCookie, sessionSeconds, setCookie, track } from './sessions';

export { name };
// DSH's connection waits for dshSsoAddress, so connection and webServer are injected after it is provided.
export const inject = ['profileContext', 'webStartup'];
const ready = ['webServer', 'connection', 'connection.authentication'];

function redirect(res: ServerResponse, location: string) {
  res.writeHead(302, { Location: location });
  res.end();
}

export async function apply(ctx: Root) {
  const { profileContext: profile, webStartup } = ctx;
  const dir = settingsDir(profile.dir);
  if (profile.name === 'desktop') {
    // The desktop app and DSH's token sign-in stay as they are. Single sign-on serves browsers that
    // reach Web Bridge through the public address saved here, and only once Web Bridge is installed.
    const address = addressFile(dir);
    const saved = await address.read();
    ctx.provide('dshSsoAddress', { trustedHosts: saved ? [new URL(saved).host] : [] });
    ctx.provide('dshSsoToken', {});
    ctx.inject(['dshWebBridge', ...ready], (scope) =>
      serve(scope, dir, saved || undefined, { saved, save: address.save }),
    );
    return;
  }
  // DSH's connection waits for this on every profile.
  ctx.provide('dshSsoAddress', { trustedHosts: [] });
  if (profile.name !== 'web') {
    ctx.provide('dshSsoToken', {});
    return;
  }
  const { publicUrl, trustedHosts } = webStartup;
  if (publicUrl !== undefined) {
    const root = publicRoot(publicUrl);
    if (!root) throw new Error('dsh-sso-login: --public-url must be an HTTPS root URL');
    if (!trustedHosts.includes(new URL(root).host)) {
      throw new Error('dsh-sso-login: add the --public-url authority to --trusted-host');
    }
  }
  // Checked here as well, so DSH lists a settings error among the entries that failed to start. The
  // part below loads the file again whenever it restarts, so it never goes back to older settings.
  await loadSettings(dir, publicUrl !== undefined);
  ctx.inject(ready, (scope) => serve(scope, dir, publicUrl));
}

async function serve(ctx: Host, dir: string, publicUrl: string | undefined, desktop?: Desktop) {
  if (ctx.webServer.protocol !== 'https:' && !['127.0.0.1', '::1'].includes(ctx.webServer.host)) {
    throw new Error('dsh-sso-login: bind HTTP to loopback behind an HTTPS reverse proxy or enable TLS');
  }
  const advertised = publicUrl !== undefined;
  const { origin, host } = new URL(publicUrl ?? 'http://localhost/');
  // On the desktop, requests that do not come through the public address keep DSH's own sign-in.
  const local = (headers: IncomingHttpHeaders) => !!desktop && (!advertised || headers.host !== host);
  const { initial, save } = await loadSettings(dir, advertised);
  const flows = createFlows();
  const sessions = createSessions(ctx, host);
  const state = createManagement(ctx, { origin, host, advertised, initial, save, sessions, flows, desktop });

  ctx.effect(() => async () => {
    state.active = false;
    flows.clear();
    await sessions.dispose();
  });
  // DSH Web prints and opens these entries; the desktop app has its own window.
  if (!desktop) {
    ctx.on('webserver/entry-url', (_base, entries) => {
      if (state.provider) entries.push({ label: 'dsh sso', url: origin + '/', open: true });
    });
  }

  ctx.on('webserver/upgrade', async (req, socket, _head, peer, next) => {
    if (local(req.headers)) return next();
    const session = sessions.lookup(req.headers);
    if (state.active && !session && state.releaseToken && peer) return next();
    if (
      !state.active ||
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
      if (local(req.headers)) return next();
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
        !state.active ||
        (advertised && headers.host !== host) ||
        !target.startsWith('/') ||
        target.startsWith('//') ||
        target.includes('\\') ||
        (advertised && headers.origin !== undefined && headers.origin !== origin)
      )
        return fail(403);
      const url = new URL(target, origin);
      const path = url.pathname;
      const home = path === '/' || path === '/index.html';
      const navigation = method === 'GET' && (!headers['sec-fetch-mode'] || headers['sec-fetch-mode'] === 'navigate');
      const lang = language(headers['accept-language'], path === logout ? url.searchParams.get('lang') : null);
      if ((home && url.searchParams.has('token')) || path === '/connect') {
        if (state.releaseToken) return next();
        return navigation ? page(res, lang, 403, 'oldLink') : fail(403);
      }
      if (
        headers['sec-fetch-site'] === 'cross-site' &&
        !(navigation && (home || path === start || path === callback))
      ) {
        return fail(403);
      }
      const provider = state.provider;
      const session = sessions.lookup(headers);
      const token =
        !session &&
        state.releaseToken &&
        (home || path === logout) &&
        ctx.connection.authentication.authenticate(req).peer;
      if (path === logout) {
        if (method === 'GET') return page(res, lang, 200, session || token ? 'confirm' : 'signedOut');
        const source = advertised ? origin : ctx.webServer.protocol + '//' + headers.host;
        if (method !== 'POST' || headers.origin !== source) return fail(403);
        const cookies = [setCookie(sessionCookie, '', 0), ...flows.cancel(headers)];
        // Mirrors the private cookieName and requestAudience in dsh-host-authentication-token, which
        // name the token cookie per listener. Other DSH ports keep their own cookies.
        const audience = new URL(ctx.webServer.protocol + '//' + headers.host);
        const secure = audience.protocol === 'https:';
        const native =
          'dsh-auth-' +
          createHash('sha256')
            .update(secure ? audience.origin : audience.host)
            .digest('base64url');
        if (cookie(headers, native))
          cookies.push(native + '=; Path=/; HttpOnly; Max-Age=0' + (secure ? '; Secure' : ''));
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
          if (!state.active || res.destroyed || state.provider !== provider) return page(res, lang, 503, 'session');
          const binding = flows.begin(headers, flow);
          if (!binding) return page(res, lang, 429, 'busy');
          res.setHeader('Set-Cookie', binding);
          return redirect(res, location);
        } catch {
          ctx.logger.warn(name + ': OIDC discovery or authorization request failed');
          return page(res, lang, 503, 'unavailable');
        }
      }

      if (provider && path === callback) {
        if (!navigation) return fail(403);
        const attempt = flows.claim(headers, url);
        if (!attempt) return page(res, lang, 403, 'expired');
        res.setHeader('Set-Cookie', attempt.clearCookie);
        const result = await provider.verify(attempt.flow, url).catch(loginError);
        if (!attempt.consume() || !state.active || res.destroyed) return page(res, lang, 403, 'expired');
        if (typeof result === 'string') {
          if (result !== 'cancelled') ctx.logger.warn(name + ': OIDC callback ' + result);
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
            ctx.logger.warn(name + ': failed to create a DSH session');
            return page(res, lang, 503, 'session');
          }
        }
        attempt.signedIn();
        return page(res, lang, 200, 'signedIn');
      }

      if (!session) {
        if (home && navigation && !token && provider) return redirect(res, start);
        // Without single sign-on, DSH's own sign-in page asks for the key.
        if (state.releaseToken) return next();
        return fail(401);
      }
      track(session, res);
      await next();
    },
    { prepend: true },
  );
}
