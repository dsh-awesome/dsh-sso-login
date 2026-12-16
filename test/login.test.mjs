import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apply } from '../dist/index.js';
import { callbackPath, host, issuer, mockProvider, origin, settings } from './provider.mjs';

const fakeIdp = mockProvider();
const crossSite = { 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'cross-site' };

async function fixture(t, { legacy = true, admin } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'sso-settings-'));
  for (const [key, value] of Object.entries({ DSH_SSO_DIR: dir, DSH_SSO_ADMIN: admin })) {
    const old = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  t.after(() => rm(dir, { recursive: true, force: true }));
  if (legacy) await settings(dir);
  const listeners = {};
  let provider;
  let dispose;
  const ctx = {
    profileContext: { name: 'web', dir },
    webServer: { host: '127.0.0.1', protocol: 'http:' },
    webStartup: { publicUrl: origin + '/', trustedHosts: [host] },
    get: () => undefined,
    effect: (setup) => (dispose = setup()),
    on: (event, fn) => (listeners[event] = fn),
    connection: {
      fetch: { register: (route) => (listeners[route.path] = route.fetch) },
      authentication: { register: (value) => (provider = value) },
      createPeer: ({ principal }) => {
        assert.equal(principal.kind, 'owner');
        const controller = new AbortController();
        return { signal: controller.signal, dispose: async () => controller.abort() };
      },
    },
  };
  t.after(() => dispose?.());
  function requestSettings(cookie, update, extra = {}) {
    const path = '/api/dsh-sso-login/settings';
    return listeners[path](
      new Request(origin + path, {
        method: update ? 'POST' : 'GET',
        headers: { host, cookie, origin, 'Content-Type': 'application/json', 'X-DSH-SSO-Login': '1', ...extra },
        body: update && JSON.stringify(update),
      }),
    );
  }

  return {
    dir,
    ctx,
    listeners,
    settings: requestSettings,
    dispose: () => dispose(),
    authenticate: (headers) => provider?.authenticate({ headers }),
  };
}

async function app(t, idp = fakeIdp, admin) {
  t.mock.method(globalThis, 'fetch', idp);
  const app = await fixture(t, { admin });
  await apply(app.ctx);
  async function send(url, cookie = '', extra = {}, method = 'GET') {
    const headers = { host, cookie, ...extra };
    const res = new EventEmitter();
    res.headers = {};
    res.setHeader = (key, val) => (res.headers[key.toLowerCase()] = val);
    res.writeHead = (status, values) => {
      res.status = status;
      for (const [key, val] of Object.entries(values ?? {})) res.setHeader(key, val);
    };
    res.end = (body = '') => {
      res.body = body;
      res.emit('close');
    };
    await app.listeners['webserver/request']({ url, headers, method }, res, async () => {
      res.peer = app.authenticate(headers);
      res.writeHead(200);
      res.end('protected');
    });
    return res;
  }
  async function start(scenario = 'success') {
    const res = await send('/oauth2/start', '', crossSite);
    assert.equal(res.status, 302);
    assert.equal(new URL(res.headers.location).origin, issuer);
    assert.match(res.headers['set-cookie'], /Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=300/);
    const flow = res.headers['set-cookie'].split(';')[0];
    const path = callbackPath(res.headers.location, scenario);
    return { flow, path };
  }
  async function login(scenario) {
    const { path, flow } = await start(scenario);
    const res = await send(path, flow, crossSite);
    assert.equal(res.status, 200);
    const [clear, session] = res.headers['set-cookie'];
    assert.match(clear, /Max-Age=0/);
    assert.match(session, /^__Host-dsh_sso_login=\S+; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800$/);
    assert.doesNotMatch(res.body, /sample-secret|code=|token=|state=/);
    return session.split(';')[0];
  }
  return { ...app, send, start, login };
}

test('only a clean entry URL is advertised, and the gate ignores forwarded identities', async (t) => {
  const { listeners, send } = await app(t);
  const entries = [];
  listeners['webserver/entry-url']('http://127.0.0.1:3080/', entries);
  assert.deepEqual(entries, [{ label: 'dsh sso', url: origin + '/', open: true }]);
  assert.equal((await send('/')).headers.location, '/oauth2/start');
  assert.equal((await send('/index.html?rd=https://elsewhere.example')).headers.location, '/oauth2/start');
  assert.equal((await send('/?token=abc')).status, 403);
  assert.equal((await send('/connect')).status, 403);
  assert.equal(
    (await send('/api/test', 'dsh-auth-fake=abc', { 'x-auth-request-email': 'user@example.org' })).status,
    401,
  );
  assert.equal((await send('/assets/index.js')).status, 401);
  assert.equal((await send('/oauth2/start', '', { host: 'other.example.org', 'x-forwarded-host': host })).status, 403);
  assert.equal(
    (await send('/oauth2/start', '', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' })).status,
    403,
  );
  assert.equal((await send('//other.example.org/oauth2/start')).status, 403);
});

async function connect(t, listeners, cookie, peer) {
  const socket = new EventEmitter();
  socket.destroy = t.mock.fn(() => socket.emit('close'));
  const next = t.mock.fn();
  await listeners['webserver/upgrade']({ headers: { host, cookie, origin } }, socket, null, peer, next);
  assert.equal(next.mock.callCount(), 1);
  return socket;
}

test('verified email grants one isolated owner peer per login, revoked on logout or unload', async (t) => {
  const { login, send, authenticate, dispose, listeners } = await app(t);
  const a = await login();
  const b = await login();
  const peer = authenticate(new Headers({ host, cookie: a }));
  assert.ok(peer);
  assert.equal((await send('/', a)).peer, peer);
  assert.notEqual((await send('/api/check', b)).peer, peer);
  assert.equal(authenticate({ host, cookie: a + '; ' + a }), undefined);
  assert.equal(authenticate({ host: 'other.example.org', cookie: a }), undefined);
  assert.equal((await send('/api/check', a, { origin: 'https://elsewhere.example' })).status, 403);

  const socket = await connect(t, listeners, a, peer);
  const out = await send('/oauth2/sign_out', a, { origin }, 'POST');
  assert.equal(out.status, 200);
  assert.match(out.headers['set-cookie'][0], /Max-Age=0/);
  assert.ok(socket.destroy.mock.callCount() === 1 && peer.signal.aborted);
  assert.equal((await send('/api/check', a)).status, 401);
  assert.ok(authenticate({ host, cookie: b }));
  await dispose();
  assert.equal(authenticate({ host, cookie: b }), undefined);
});

test('a browser binding and one-time state are both required', async (t) => {
  const { start, send } = await app(t);
  const first = await start();
  const second = await start();
  assert.equal((await send(first.path)).status, 403);
  assert.equal((await send(first.path, second.flow)).status, 403);
  const result = await Promise.all([send(first.path, first.flow), send(first.path, first.flow)]);
  assert.deepEqual(result.map((r) => r.status).sort(), [200, 403]);
  assert.equal((await send(first.path, first.flow)).status, 403);
});

test('expired login flows and sessions are rejected', async (t) => {
  const { start, send, login, authenticate } = await app(t);
  const now = Date.now();
  const { path, flow } = await start();
  const session = await login();
  t.mock.method(Date, 'now', () => now + 9 * 3600 * 1000);
  assert.equal((await send(path, flow)).status, 403);
  assert.equal(authenticate({ host, cookie: session }), undefined);
});

test('OIDC verification rejects invalid identity, signature and claims', async (t) => {
  const { start, send } = await app(t);
  for (const scenario of [
    'denied',
    'unverified',
    'wrong-type',
    'nonce',
    'audience',
    'issuer',
    'expired',
    'signature',
    'subject',
  ]) {
    const { flow, path } = await start(scenario);
    const result = await send(path, flow, crossSite);
    assert.equal(result.status, 403, scenario);
    assert.doesNotMatch(String(result.headers['set-cookie']), /__Host-dsh_sso_login/);
    assert.doesNotMatch(result.body, /sample-secret|code=|token=|state=/);
  }
});

test('supports verified UserInfo and client_secret_post', async (t) => {
  const { login } = await app(t, mockProvider({ token_endpoint_auth_methods_supported: ['client_secret_post'] }));
  await login('userinfo');
});

test('unavailable or incompatible discovery never issues a cookie, a later retry can recover', async (t) => {
  let fetchIdp = mockProvider({ code_challenge_methods_supported: ['plain'] });
  const { send } = await app(t, (...args) => fetchIdp(...args));
  const failure = await send('/oauth2/start');
  assert.equal(failure.status, 503);
  assert.equal(failure.headers['set-cookie'], undefined);
  fetchIdp = fakeIdp;
  assert.equal((await send('/oauth2/start')).status, 302);
});

test('rejects missing or unsafe configuration before registering the provider', async (t) => {
  const { ctx, dir, listeners } = await fixture(t);
  ctx.webServer.host = '192.0.2.22';
  await assert.rejects(apply(ctx), /loopback/);
  ctx.webServer.host = '127.0.0.1';
  for (const url of ['http://dsh.example.org', origin + '/prefix/', 'https://other.example.org/', origin + '?x=1']) {
    ctx.webStartup.publicUrl = url;
    await assert.rejects(apply(ctx));
  }
  ctx.webStartup.publicUrl = origin;
  for (const list of ['', '*@example.org', 'bad@host', 'bad@ex..org']) {
    await writeFile(join(dir, 'allowed-emails'), list);
    await assert.rejects(apply(ctx), /allowed-emails|allowed emails/);
  }
  await settings(dir);
  await writeFile(join(dir, 'provider.env'), 'OAUTH2_PROXY_OIDC_ISSUER_URL=http://id.example.org');
  await assert.rejects(apply(ctx), /HTTPS/);
  await settings(dir);
  await rm(join(dir, 'client-secret'));
  await assert.rejects(apply(ctx), /client-secret/);
  assert.deepEqual(listeners, {});
});

test('only the confirmation document allows the browser to send a same-origin form Origin', async (t) => {
  const { login, send, authenticate } = await app(t);
  const session = await login();
  const path = '/oauth2/sign_out?lang=zh';
  const confirm = await send(path, session);
  assert.equal(confirm.headers['referrer-policy'], 'same-origin');
  assert.match(confirm.body, /<html lang="zh">/);
  assert.match(confirm.body, /<form method="post" action="\/oauth2\/sign_out\?lang=zh">/);
  assert.match(confirm.body, /<a href="\/">取消<\/a>/);
  assert.match(confirm.headers['content-security-policy'], /style-src 'sha256-[^']+';/);
  assert.match(confirm.headers['content-security-policy'], /form-action 'self'/);
  for (const headers of [{}, { origin: 'null' }, { origin: 'https://other.example.org' }]) {
    assert.equal((await send(path, session, headers, 'POST')).status, 403);
    assert.ok(authenticate({ host, cookie: session }));
  }
  const out = await send(path, session, { origin }, 'POST');
  assert.match(out.body, /已退出 DSH/);
  assert.equal(out.headers['referrer-policy'], 'no-referrer');
  const anonymous = await send('/oauth2/sign_out');
  assert.match(anonymous.body, /Signed out of DSH/);
  assert.doesNotMatch(anonymous.body, /<form/);
});

test('independent tabs can finish in either order with just one Strict session', async (t) => {
  const { start, send, ctx } = await app(t);
  const create = t.mock.method(ctx.connection, 'createPeer');
  const a = await start();
  const b = await start();
  const cookies = a.flow + '; ' + b.flow;
  const duplicate = await send(a.path + '&state=other', cookies, crossSite);
  assert.equal(duplicate.status, 403);
  assert.equal(duplicate.headers['set-cookie'], undefined);
  const wrong = await send(a.path, a.flow.split('=')[0] + '=' + b.flow.split('=')[1], crossSite);
  assert.equal(wrong.status, 403);
  assert.equal(wrong.headers['set-cookie'], undefined);
  const responses = await Promise.all([send(b.path, cookies, crossSite), send(a.path, cookies, crossSite)]);
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(response.headers['referrer-policy'], 'no-referrer');
    assert.match(response.body, /http-equiv="refresh"/);
  }
  assert.equal(create.mock.callCount(), 1);
  assert.equal(
    responses.flatMap((r) => r.headers['set-cookie']).filter((c) => c.includes('SameSite=Strict')).length,
    1,
  );
  assert.equal((await send(a.path, cookies, crossSite)).status, 403);
  assert.equal((await send(b.path, cookies, crossSite)).status, 403);
});

test('per-browser login limit is bounded and logout cancels every pending tab', async (t) => {
  const { start, send } = await app(t);
  const tabs = [];
  for (let i = 0; i < 8; i++) tabs.push(await start());
  const cookies = tabs.map((tab) => tab.flow).join('; ');
  assert.equal((await send('/oauth2/start', cookies)).status, 429);
  const out = await send('/oauth2/sign_out', cookies, { origin }, 'POST');
  assert.equal(out.headers['set-cookie'].length, 9);
  for (const { path } of tabs) assert.equal((await send(path, cookies, crossSite)).status, 403);
  assert.equal((await send('/oauth2/start', cookies)).status, 302);
});

test('logout during the code exchange cannot recreate the session', async (t) => {
  const pending = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const { start, send } = await app(t, async (input, init) => {
    if (new URL(input).pathname === '/token') {
      pending.resolve();
      await resume.promise;
    }
    return fakeIdp(input, init);
  });
  const { flow, path } = await start();
  const callback = send(path, flow, crossSite);
  await pending.promise;
  await send('/oauth2/sign_out', flow, { origin }, 'POST');
  resume.resolve();
  const result = await callback;
  assert.equal(result.status, 403);
  assert.doesNotMatch(String(result.headers['set-cookie']), /dsh_sso_login/);
});

test('anonymous pages distinguish cancelled, stale, denied and unavailable without reflecting input', async (t) => {
  let offline = false;
  const { start, send, ctx } = await app(t, (input, init) => {
    if (offline && new URL(input).pathname === '/token') throw new TypeError('sample-secret');
    return fakeIdp(input, init);
  });
  const warnings = [];
  ctx.logger = { warn: (message) => warnings.push(message) };
  const zh = { 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' };
  const stale = await send('/oauth2/callback?state=<unsafe>', '', zh);
  assert.match(stale.body, /登录链接已失效/);
  const old = await send('/?token=sample-secret', '', zh);
  assert.match(old.body, /链接不可用/);
  const first = await start();
  const cancel = new URL(first.path, origin);
  cancel.searchParams.delete('code');
  cancel.searchParams.set('error', 'access_denied');
  cancel.searchParams.set('error_description', 'sample-secret');
  const cancelled = await send(cancel.pathname + cancel.search, first.flow, zh);
  assert.match(cancelled.body, /已取消登录/);
  const second = await start('denied');
  const denied = await send(second.path, second.flow, zh);
  assert.match(denied.body, /没有访问权限/);
  const third = await start();
  offline = true;
  const unavailable = await send(third.path, third.flow, zh);
  assert.equal(unavailable.status, 503);
  assert.match(unavailable.body, /暂时无法登录/);
  assert.match(warnings.join(' '), /unavailable/);
  for (const res of [stale, old, cancelled, denied, unavailable]) {
    assert.match(res.body, /name="viewport"/);
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.doesNotMatch(res.body, /sample-secret|<unsafe>|__DSH_BOOT__|@example|<script/);
  }
  assert.doesNotMatch(warnings.join(' '), /sample-secret|code=|state=|@example/);
});

test('a session creation failure returns a retry page', async (t) => {
  const { ctx, start, send } = await app(t);
  ctx.connection.createPeer = () => {
    throw new Error('private detail');
  };
  const { path, flow } = await start();
  const result = await send(path, flow, crossSite);
  assert.equal(result.status, 503);
  assert.match(result.body, /Couldn’t start a session/);
  assert.doesNotMatch(result.body, /private detail/);
});

test('the session lifetime closes existing WebSockets', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { login, authenticate, listeners } = await app(t);
  const session = await login();
  const headers = { host, cookie: session, origin };
  const peer = authenticate(headers);
  const socket = await connect(t, listeners, session, peer);
  t.mock.timers.tick(8 * 3600 * 1000);
  assert.equal(socket.destroy.mock.callCount(), 1);
  assert.ok(peer.signal.aborted);
  assert.equal(authenticate(headers), undefined);
});

test('legacy access does not silently promote the first allowed address', async (t) => {
  const { login, settings } = await app(t);
  const cookie = await login();
  assert.deepEqual(await (await settings(cookie)).json(), { notice: 'external' });
  assert.equal((await settings(cookie, {})).status, 403);
});

test('settings are administrator-only, reject stale edits and immediately revoke removed addresses', async (t) => {
  const { login, settings, dir, authenticate, send, start } = await app(t, fakeIdp, 'user@example.org');
  const admin = await login();
  const other = await login('other');
  const pending = await start('other');
  assert.equal((await settings('')).status, 403);
  assert.equal((await settings(admin, undefined, { 'X-DSH-SSO-Login': '0' })).status, 403);
  const limited = await (await settings(other)).json();
  assert.deepEqual(limited, { notice: 'adminOnly' });
  const initial = await (await settings(admin)).json();
  assert.equal(initial.canDisableToken, true);
  assert.equal(initial.config.callback, origin + '/oauth2/callback');
  assert.equal(initial.config.issuer, issuer);
  assert.doesNotMatch(JSON.stringify(initial), /sample-secret|secret/i);
  const change = { ...initial.config, secret: '', emails: ['user@example.org', 'guest@example.net'] };
  assert.equal((await settings(other, change)).status, 403);
  assert.equal((await settings(admin, change, { origin: 'null' })).status, 403);
  assert.equal((await settings(admin, { ...change, emails: ['guest@example.net'] })).status, 400);
  assert.equal((await settings(admin, { ...change, emails: ['user@example.org', '*@example.org'] })).status, 400);
  assert.equal((await settings(admin, { ...change, issuer: 'https://other.example.org' })).status, 400);
  assert.equal((await settings(admin, { ...change, clientId: 'another' })).status, 400);
  const peer = authenticate({ host, cookie: other });
  assert.ok(peer);
  const responses = await Promise.all([settings(admin, change), settings(admin, change)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await settings(admin, change)).status, 409);
  assert.ok(peer.signal.aborted);
  assert.equal(authenticate({ host, cookie: other }), undefined);
  assert.ok(authenticate({ host, cookie: admin }));
  assert.equal((await send(pending.path, pending.flow, crossSite)).status, 403);
  const saved = join(dir, 'settings.json');
  assert.equal((await stat(saved)).mode & 0o777, 0o600);
  const file = JSON.parse(await readFile(saved, 'utf8'));
  assert.equal(file.secret, 'sample-secret');
  assert.equal(file.admin, 'user@example.org');
  assert.match(await readFile(join(dir, 'allowed-emails'), 'utf8'), /other\+test/);
  assert.equal((await send('/oauth2/setup')).status, 401);
  const fresh = await start('other');
  assert.equal((await send(fresh.path, fresh.flow, crossSite)).status, 403);
  const active = await login('guest');
  assert.ok(authenticate({ host, cookie: active }));
  const reloaded = await (await settings(admin)).json();
  const update = await settings(admin, { ...reloaded.config, secret: 'new-client-secret' });
  assert.equal(update.status, 200);
  assert.doesNotMatch(await update.text(), /new-client-secret/);
  assert.equal(authenticate({ host, cookie: active }), undefined);
  assert.ok(authenticate({ host, cookie: admin }));
});

test('an empty profile is configured only by a native owner in Settings', async (t) => {
  const { dir, ctx, settings } = await fixture(t, { legacy: false });
  t.mock.method(globalThis, 'fetch', fakeIdp);
  let tokenEnabled = false;
  ctx.provide = (name) => {
    assert.equal(name, 'dshSsoToken');
    tokenEnabled = true;
    return async () => {
      tokenEnabled = false;
    };
  };
  ctx.connection.authentication.authenticate = (req) =>
    tokenEnabled && req.headers.get('cookie') === 'native=test' ? { peer: {} } : { rejection: 401 };
  await apply(ctx);
  assert.equal(tokenEnabled, true);
  const send = (body) => settings('native=test', body);
  assert.equal((await settings('')).status, 403);
  const { config, canDisableToken } = await (await send()).json();
  assert.equal(canDisableToken, false);
  assert.equal(config.enabled, false);
  assert.equal(config.disableToken, false);
  const initial = {
    ...config,
    issuer,
    clientId: 'sample-client',
    secret: 'sample-secret',
    admin: 'user@example.org',
    emails: ['user@example.org'],
  };
  assert.equal((await settings('', initial)).status, 403);
  assert.equal((await send({ ...initial, disableToken: true })).status, 400);
  assert.equal((await send({ ...initial, enabled: true, disableToken: true })).status, 400);
  const saved = await (await send(initial)).json();
  assert.equal(saved.config.enabled, false);
  assert.doesNotMatch(JSON.stringify(saved), /sample-secret/);
  const enabled = await (await send({ ...saved.config, secret: '', enabled: true })).json();
  assert.equal(enabled.config.enabled, true);
  assert.equal(enabled.config.disableToken, false);
  const rejected = await send({ ...enabled.config, secret: '', disableToken: true });
  assert.equal((await rejected.json()).error, 'loginRequired');
  assert.equal(tokenEnabled, true);
  assert.equal((await send({ ...enabled.config, secret: '', enabled: false })).status, 200);
  assert.equal(JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8')).enabled, false);
});
