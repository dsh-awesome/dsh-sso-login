import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apply } from '../dist/index.js';
import { callbackPath, host, issuer, mockProvider, origin, sample, settings } from './provider.mjs';

const idp = mockProvider();
const crossSite = { 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'cross-site' };
const settingsPath = '/api/dsh-sso-login/settings';

// A fake DSH host. `settings: false` starts from an empty profile; `bridge: false` leaves Web Bridge out.
async function fakeHost(t, { idp: fetch = idp, settings: initial = {}, profile = 'web', bridge = true } = {}) {
  t.mock.method(globalThis, 'fetch', fetch);
  const dir = await mkdtemp(join(tmpdir(), 'sso-test-'));
  const previous = process.env.DSH_SSO_DIR;
  process.env.DSH_SSO_DIR = dir;
  t.after(async () => {
    await dispose?.();
    if (previous === undefined) delete process.env.DSH_SSO_DIR;
    else process.env.DSH_SSO_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  if (initial) await settings(dir, initial);

  const hooks = {};
  const warnings = [];
  const provided = [];
  const addresses = [];
  const injected = [];
  let authenticator;
  let dispose;
  let pending;
  const ctx = {
    tools: { register: (tool) => (hooks.tool = tool) },
    logger: { warn: (message) => warnings.push(message) },
    profileContext: { name: profile, dir },
    webServer: { host: '127.0.0.1', port: 3080, protocol: 'http:' },
    webStartup: profile === 'web' ? { publicUrl: origin + '/', trustedHosts: [host] } : { trustedHosts: [] },
    get: () => undefined,
    provide(name, value) {
      if (name === 'dshSsoAddress') return void addresses.push(value);
      assert.equal(name, 'dshSsoToken');
      // Like DSH, a service can have only one provider at a time.
      if (tokenOn()) throw new Error('service "dshSsoToken" has been registered');
      const entry = { active: true };
      provided.push(entry);
      return async () => (entry.active = false);
    },
    inject(services, apply) {
      if (services.includes('tools')) return apply({ ...ctx, effect: () => {} });
      injected.push(services);
      if (bridge || !services.includes('dshWebBridge')) pending = apply(ctx);
    },
    effect: (setup) => (dispose = setup()),
    on: (event, fn) => (hooks[event] = fn),
    connection: {
      fetch: { register: (route) => (hooks[route.path] = route.fetch) },
      createPeer() {
        const controller = new AbortController();
        return { signal: controller.signal, dispose: async () => controller.abort() };
      },
      authentication: {
        register: (value) => (authenticator = value),
        // DSH's own token sign-in: a `native=token` cookie while the plugin provides dshSsoToken.
        authenticate(req) {
          const cookie = req.headers instanceof Headers ? req.headers.get('cookie') : req.headers.cookie;
          return tokenOn() && cookie?.includes('native=token') ? { peer: {} } : {};
        },
      },
    },
  };
  const tokenOn = () => provided.some((entry) => entry.active);

  async function send(url, cookie = '', extra = {}, method = 'GET') {
    const headers = { host, cookie, ...extra };
    const res = new EventEmitter();
    res.headers = {};
    res.setHeader = (key, value) => (res.headers[key.toLowerCase()] = value);
    res.writeHead = (status, values = {}) => {
      res.status = status;
      for (const [key, value] of Object.entries(values)) res.setHeader(key, value);
    };
    res.end = (body = '') => {
      res.body = body;
      res.emit('close');
    };
    await hooks['webserver/request']({ url, headers, method }, res, async () => {
      res.passed = true;
      res.peer = authenticator.authenticate({ headers });
      res.writeHead(200);
      res.end();
    });
    return res;
  }

  async function start(scenario = 'success', cookie = '') {
    const res = await send('/oauth2/start', cookie, crossSite);
    assert.equal(res.status, 302);
    assert.match(
      res.headers['set-cookie'],
      /^__Host-dsh_sso_flow_\S+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=300$/,
    );
    return { flow: res.headers['set-cookie'].split(';')[0], path: callbackPath(res.headers.location, scenario) };
  }

  async function login(scenario) {
    const { flow, path } = await start(scenario);
    const res = await send(path, flow, crossSite);
    assert.equal(res.status, 200);
    const [clear, session] = res.headers['set-cookie'];
    assert.match(clear, /Max-Age=0/);
    assert.match(session, /^__Host-dsh_sso_login=\S+; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800$/);
    return session.split(';')[0];
  }

  function api(cookie, body, extra = {}) {
    return hooks[settingsPath](
      new Request(origin + settingsPath, {
        method: body ? 'POST' : 'GET',
        headers: { host, cookie, origin, 'content-type': 'application/json', 'x-dsh-sso-login': '1', ...extra },
        body: body && (typeof body === 'string' ? body : JSON.stringify(body)),
      }),
    );
  }

  return {
    ctx,
    dir,
    hooks,
    warnings,
    tokenOn,
    addresses,
    injected,
    async apply() {
      pending = undefined;
      await apply(ctx);
      await pending;
    },
    dispose: () => dispose(),
    peer: (cookie, headerHost = host) => authenticator?.authenticate({ headers: { host: headerHost, cookie } }),
    send,
    start,
    login,
    api,
  };
}

async function running(t, options) {
  const app = await fakeHost(t, options);
  await app.apply();
  return app;
}

async function upgrade(app, cookie, peer, origin_ = origin) {
  const socket = new EventEmitter();
  socket.destroyed = 0;
  socket.destroy = () => {
    socket.destroyed++;
    socket.emit('close');
  };
  let passed = false;
  await app.hooks['webserver/upgrade']({ headers: { host, cookie, origin: origin_ } }, socket, null, peer, async () => {
    passed = true;
  });
  return { socket, passed };
}

test('unsafe startup options and invalid settings stop the plugin before it registers anything', async (t) => {
  const app = await fakeHost(t);
  app.ctx.webServer.host = '0.0.0.0';
  await assert.rejects(app.apply(), /loopback/);
  app.ctx.webServer.host = '::1';
  for (const url of ['http://dsh.example.org/', origin + '/prefix/', 'https://other.example.org/', origin + '/?x=1']) {
    app.ctx.webStartup.publicUrl = url;
    await assert.rejects(app.apply());
  }
  app.ctx.webStartup.publicUrl = origin;
  const invalid = [
    [{ emails: [] }, /emails/],
    [{ emails: ['*@example.org'] }, /emails/],
    [{ emails: ['a@b@example.org', 'user@example.org'] }, /emails/],
    [{ emails: ['bad@ex..org', 'user@example.org'] }, /emails/],
    [{ emails: ['bad@host', 'user@example.org'] }, /emails/],
    [{ emails: 'user@example.org' }, /emails/],
    [{ issuer: 'http://id.example.org' }, /HTTPS issuer/],
    [{ issuer: issuer + '/#x' }, /HTTPS issuer/],
    [{ clientId: 'bad client' }, /clientId/],
    [{ secret: '' }, /invalid secret/],
    [{ secret: ' ' }, /invalid secret/],
    [{ secret: 'line\nbreak' }, /invalid secret/],
    [{ admin: undefined }, /admin must be one of the emails/],
    [{ admin: 'guest@example.net' }, /admin must be one of the emails/],
    [{ enabled: false, disableToken: true }, /at least one login method/],
  ];
  for (const [changes, error] of invalid) {
    await settings(app.dir, changes);
    await assert.rejects(app.apply(), error);
  }
  app.injected.length = 0;
  await writeFile(join(app.dir, 'settings.json'), '{"secret":"leaked-secret",');
  await assert.rejects(app.apply(), (error) => /not valid JSON/.test(error.message) && !/leaked/.test(error.message));
  // Failing before it waits for DSH's connection, so DSH reports the error, still leaves the connection its hosts.
  assert.ok(app.addresses.length > 0 && app.injected.length === 0);
  app.ctx.webStartup.publicUrl = undefined;
  await settings(app.dir);
  await assert.rejects(app.apply(), /HTTPS public address/);
  assert.deepEqual(app.hooks, {});
});

test('a profile other than web or desktop only keeps token sign-in available', async (t) => {
  const app = await fakeHost(t, { settings: false, profile: 'cli' });
  await app.apply();
  assert.deepEqual(app.hooks, {});
  assert.deepEqual(app.addresses, [{ trustedHosts: [] }]);
  assert.ok(app.tokenOn());
});

test('the desktop serves single sign-on only with Web Bridge and leaves loopback traffic to DSH', async (t) => {
  const alone = await fakeHost(t, { settings: false, profile: 'desktop', bridge: false });
  await alone.apply();
  assert.deepEqual(alone.injected, [['dshWebBridge', 'webServer', 'connection', 'connection.authentication']]);
  assert.deepEqual(alone.hooks, {});
  assert.deepEqual(alone.addresses, [{ trustedHosts: [] }]);
  assert.ok(alone.tokenOn());

  const app = await running(t, { settings: false, profile: 'desktop' });
  const loopback = { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' };
  const page = await app.send('/', '', loopback);
  assert.ok(page.passed);
  assert.equal(page.headers['cache-control'], undefined);
  assert.equal(app.hooks['webserver/entry-url'], undefined);
  const owner = 'native=token';
  const { config, canDisableToken, address } = await (await app.api(owner, undefined, loopback)).json();
  assert.equal(canDisableToken, false);
  assert.equal(config.callback, '');
  const local = 'http://127.0.0.1:3080/';
  assert.deepEqual(address, { saved: '', active: local, local });
  const setup = { ...config, ...sample, enabled: false, disableToken: false, emails: [sample.admin] };
  const saved = await (await app.api(owner, setup, loopback)).json();
  const enable = await app.api(owner, { ...saved.config, secret: '', enabled: true }, loopback);
  assert.equal((await enable.json()).error, 'https');
});

test('a desktop public address applies after a restart, where DSH trusts its host and serves sign-in on it', async (t) => {
  const app = await running(t, { profile: 'desktop', settings: { enabled: false, disableToken: false } });
  const loopback = { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' };
  const owner = 'native=token';
  const move = async (address, extra = loopback) => {
    const { config } = await (await app.api(owner, undefined, loopback)).json();
    return app.hooks['/api/dsh-sso-login/address'](
      new Request('http://127.0.0.1:3080/api/dsh-sso-login/address', {
        method: 'POST',
        headers: { cookie: owner, 'content-type': 'application/json', 'x-dsh-sso-login': '1', ...extra },
        body: JSON.stringify({ revision: config.revision, address }),
      }),
    );
  };
  for (const address of [
    'http://dsh.example.org',
    origin + '/dsh/',
    origin + '/?a=1',
    'https://user@dsh.example.org',
  ]) {
    assert.equal((await (await move(address)).json()).error, 'address');
  }
  assert.equal((await move(origin, { ...loopback, origin: origin })).status, 403);
  const reply = await (await move(origin)).json();
  assert.deepEqual(reply.address, {
    saved: origin + '/',
    active: 'http://127.0.0.1:3080/',
    local: 'http://127.0.0.1:3080/',
  });
  // Still the old address in this run, so single sign-on cannot start yet.
  assert.equal(reply.config.callback, '');
  const file = join(app.dir, 'address.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { address: origin + '/' });

  await app.dispose();
  const next = await fakeHost(t, { profile: 'desktop', settings: false });
  process.env.DSH_SSO_DIR = app.dir;
  await next.apply();
  assert.deepEqual(next.addresses, [{ trustedHosts: [host] }]);
  const { config, address } = await (await next.api(owner)).json();
  assert.equal(address.active, origin + '/');
  assert.equal(config.callback, origin + '/oauth2/callback');
  const enabled = await (await next.api(owner, { ...config, secret: '', enabled: true })).json();
  assert.equal(enabled.config.enabled, true);
  assert.equal((await next.api(owner, { ...enabled.config, secret: '', disableToken: true })).status, 400);
  assert.ok(next.tokenOn());
  // The public host gets single sign-on; loopback still reaches DSH directly.
  assert.equal((await next.send('/', '', { 'sec-fetch-mode': 'navigate' })).headers.location, '/oauth2/start');
  assert.ok((await next.send('/', '', loopback)).passed);
  const admin = await next.login();
  assert.ok(next.peer(admin));
  assert.equal(next.peer(admin, '127.0.0.1:3080'), undefined);
  const locked = await next.hooks['/api/dsh-sso-login/address'](
    new Request(origin + '/api/dsh-sso-login/address', {
      method: 'POST',
      headers: { host, origin, cookie: admin, 'content-type': 'application/json', 'x-dsh-sso-login': '1' },
      body: JSON.stringify({ revision: enabled.config.revision, address: '' }),
    }),
  );
  assert.equal((await locked.json()).error, 'addressLocked');
});

test('anonymous visitors are sent to sign-in and only the clean public URL is advertised', async (t) => {
  const app = await running(t);
  const entries = [];
  app.hooks['webserver/entry-url']('http://127.0.0.1:3080/', entries);
  assert.deepEqual(entries, [{ label: 'dsh sso', url: origin + '/', open: true }]);
  const home = await app.send('/');
  assert.equal(home.headers.location, '/oauth2/start');
  for (const [key, value] of Object.entries({
    'cache-control': 'private, no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  }))
    assert.equal(home.headers[key], value);
  assert.equal((await app.send('/index.html')).headers.location, '/oauth2/start');
  assert.equal((await app.send('/?token=abc')).status, 403);
  assert.equal((await app.send('/connect')).status, 403);
  assert.equal((await app.send('/assets/index.js')).status, 401);
  assert.equal(
    (await app.send('/oauth2/start', '', { host: 'other.example.org', 'x-forwarded-host': host })).status,
    403,
  );
  assert.equal((await app.send('/oauth2/start', '', { origin: 'https://other.example.org' })).status, 403);
  assert.equal((await app.send('/oauth2/start', '', { 'sec-fetch-mode': 'cors' })).status, 403);
  assert.equal(
    (await app.send('/api/x', '', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' })).status,
    403,
  );
  assert.equal((await app.send('//other.example.org/oauth2/start')).status, 403);
  assert.equal((await app.send('/\\other.example.org')).status, 403);
});

test('each verified login gets its own owner peer, which sign-out and unloading revoke', async (t) => {
  const app = await running(t);
  const a = await app.login();
  const b = await app.login();
  const peer = app.peer(a);
  assert.ok(peer);
  assert.notEqual(app.peer(b), peer);
  assert.equal((await app.send('/', a)).peer, peer);
  assert.notEqual((await app.send('/api/x', b)).peer, peer);
  assert.equal((await app.send('/api/x', a, { origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await app.send('/oauth2/start', a, crossSite)).headers.location, '/');
  assert.equal(app.peer(a + '; ' + a), undefined);
  assert.equal(app.peer(a, 'other.example.org'), undefined);

  const { socket, passed } = await upgrade(app, a, peer);
  assert.ok(passed);
  assert.equal((await upgrade(app, a, peer, 'https://elsewhere.example')).socket.destroyed, 1);
  assert.equal((await upgrade(app, a, app.peer(b))).socket.destroyed, 1);
  const out = await app.send('/oauth2/sign_out', a, { origin }, 'POST');
  assert.equal(out.status, 200);
  assert.match(out.headers['set-cookie'][0], /^__Host-dsh_sso_login=; .*Max-Age=0$/);
  assert.equal(socket.destroyed, 1);
  assert.ok(peer.signal.aborted);
  assert.equal((await app.send('/api/x', a)).status, 401);
  assert.ok(app.peer(b));
  await app.dispose();
  assert.equal(app.peer(b), undefined);
});

test('a callback needs its own one-time state and the matching browser cookie', async (t) => {
  let exchanges = 0;
  const app = await running(t, {
    idp: (input, init) => {
      if (new URL(input).pathname === '/token') exchanges++;
      return idp(input, init);
    },
  });
  const first = await app.start();
  const second = await app.start();
  assert.equal((await app.send(first.path)).status, 403);
  assert.equal((await app.send(first.path, second.flow)).status, 403);
  const swapped = first.flow.split('=')[0] + '=' + second.flow.split('=')[1];
  assert.equal((await app.send(first.path, swapped)).status, 403);
  assert.equal((await app.send(first.path + '&state=x', first.flow)).status, 403);
  const results = await Promise.all([app.send(first.path, first.flow), app.send(first.path, first.flow)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 403]);
  assert.equal((await app.send(first.path, first.flow)).status, 403);
  assert.equal(exchanges, 1);
});

test('login flows expire after five minutes and sessions after eight hours', async (t) => {
  const app = await running(t);
  const now = Date.now();
  const { flow, path } = await app.start();
  const session = await app.login();
  t.mock.method(Date, 'now', () => now + 301 * 1000);
  assert.equal((await app.send(path, flow)).status, 403);
  assert.ok(app.peer(session));
  t.mock.method(Date, 'now', () => now + 9 * 3600 * 1000);
  assert.equal(app.peer(session), undefined);
});

test('the session timer closes open WebSockets', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = await running(t);
  const session = await app.login();
  const peer = app.peer(session);
  const { socket } = await upgrade(app, session, peer);
  t.mock.timers.tick(8 * 3600 * 1000);
  assert.equal(socket.destroyed, 1);
  assert.ok(peer.signal.aborted);
  assert.equal(app.peer(session), undefined);
});

test('identity tokens with a bad signature, claims or unapproved email are refused without a session', async (t) => {
  const app = await running(t);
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
    'unverified-userinfo',
    'mismatch',
  ]) {
    const { flow, path } = await app.start(scenario);
    const res = await app.send(path, flow, crossSite);
    assert.equal(res.status, 403, scenario);
    assert.doesNotMatch(String(res.headers['set-cookie']), /__Host-dsh_sso_login/, scenario);
    assert.doesNotMatch(res.body, /sample-secret|code=|state=/, scenario);
  }
});

test('an email from UserInfo and client_secret_post are accepted', async (t) => {
  const app = await running(t, {
    idp: mockProvider({ token_endpoint_auth_methods_supported: ['client_secret_post'] }),
  });
  assert.ok(app.peer(await app.login('userinfo')));
});

test('a provider without S256 or out of reach gets a retry page, and a later attempt recovers', async (t) => {
  let fetch = mockProvider({ code_challenge_methods_supported: ['plain'] });
  const app = await running(t, { idp: (...args) => fetch(...args) });
  const failed = await app.send('/oauth2/start');
  assert.equal(failed.status, 503);
  assert.match(failed.body, /Sign-in unavailable/);
  assert.equal(failed.headers['set-cookie'], undefined);
  fetch = idp;
  assert.equal((await app.send('/oauth2/start')).status, 302);
});

test('sign-out is confirmed on a page whose form alone can send the same-origin Origin', async (t) => {
  const app = await running(t);
  const session = await app.login();
  const confirm = await app.send('/oauth2/sign_out?lang=zh', session);
  assert.equal(confirm.headers['referrer-policy'], 'same-origin');
  assert.match(confirm.body, /<html lang="zh">/);
  assert.match(
    confirm.body,
    /<form method="post" action="\/oauth2\/sign_out\?lang=zh"><button type="submit">退出登录<\/button><\/form><a href="\/">取消<\/a>/,
  );
  const css = /<style>([\s\S]*)<\/style>/.exec(confirm.body)[1];
  const hash = createHash('sha256').update(css).digest('base64');
  assert.equal(
    confirm.headers['content-security-policy'],
    `default-src 'none'; style-src 'sha256-${hash}'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
  );
  for (const headers of [{}, { origin: 'null' }, { origin: 'https://other.example.org' }]) {
    assert.equal((await app.send('/oauth2/sign_out', session, headers, 'POST')).status, 403);
    assert.ok(app.peer(session));
  }
  const pending = await app.start();
  // The token cookie DSH sets for this listener is cleared too.
  const native = 'dsh-auth-' + createHash('sha256').update(host).digest('base64url');
  const out = await app.send(
    '/oauth2/sign_out?lang=zh',
    [session, pending.flow, native + '=x'].join('; '),
    { origin },
    'POST',
  );
  assert.equal(out.status, 200);
  assert.match(out.body, /已退出 DSH/);
  assert.equal(out.headers['referrer-policy'], 'no-referrer');
  assert.equal(out.headers['set-cookie'].length, 3);
  assert.equal(out.headers['set-cookie'][2], native + '=; Path=/; HttpOnly; Max-Age=0');
  assert.equal(app.peer(session), undefined);
  assert.equal((await app.send(pending.path, pending.flow)).status, 403);
  const anonymous = await app.send('/oauth2/sign_out', '', { 'accept-language': 'en-US' });
  assert.match(anonymous.body, /Signed out of DSH/);
  assert.doesNotMatch(anonymous.body, /<form/);
});

test('tabs that finish sign-in in either order share one Strict session', async (t) => {
  const app = await running(t);
  const created = t.mock.method(app.ctx.connection, 'createPeer');
  const a = await app.start();
  const b = await app.start();
  const cookies = a.flow + '; ' + b.flow;
  for (const [path, cookie] of [
    [a.path + '&state=other', cookies],
    [a.path, a.flow.split('=')[0] + '=' + b.flow.split('=')[1]],
  ]) {
    const refused = await app.send(path, cookie, crossSite);
    assert.equal(refused.status, 403);
    assert.equal(refused.headers['set-cookie'], undefined);
  }
  const responses = await Promise.all([app.send(b.path, cookies, crossSite), app.send(a.path, cookies, crossSite)]);
  for (const res of responses) {
    assert.equal(res.status, 200);
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.match(res.body, /<meta http-equiv="refresh" content="0;url=\/">/);
  }
  assert.equal(created.mock.callCount(), 1);
  const sessions = responses.flatMap((r) => r.headers['set-cookie']).filter((c) => c.includes('SameSite=Strict'));
  assert.equal(sessions.length, 1);
  assert.equal((await app.send(a.path, cookies, crossSite)).status, 403);
  assert.equal((await app.send(b.path, cookies, crossSite)).status, 403);
});

test('one browser can hold eight pending sign-ins, and sign-out cancels them all', async (t) => {
  const app = await running(t);
  const tabs = [];
  for (let i = 0; i < 8; i++) tabs.push(await app.start());
  const cookies = tabs.map((tab) => tab.flow).join('; ');
  const busy = await app.send('/oauth2/start', cookies);
  assert.equal(busy.status, 429);
  assert.match(busy.body, /Too many sign-in attempts/);
  const out = await app.send('/oauth2/sign_out', cookies, { origin }, 'POST');
  assert.equal(out.headers['set-cookie'].length, 9);
  for (const { path } of tabs) assert.equal((await app.send(path, cookies, crossSite)).status, 403);
  assert.equal((await app.send('/oauth2/start', cookies)).status, 302);
});

test('signing out during the code exchange keeps the browser signed out', async (t) => {
  const reached = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const app = await running(t, {
    idp: async (input, init) => {
      if (new URL(input).pathname === '/token') {
        reached.resolve();
        await resume.promise;
      }
      return idp(input, init);
    },
  });
  const { flow, path } = await app.start();
  const callback = app.send(path, flow, crossSite);
  await reached.promise;
  await app.send('/oauth2/sign_out', flow, { origin }, 'POST');
  resume.resolve();
  const res = await callback;
  assert.equal(res.status, 403);
  assert.doesNotMatch(String(res.headers['set-cookie']), /dsh_sso_login/);
});

test('error pages tell the cases apart in the browser language without echoing input or secrets', async (t) => {
  let offline = false;
  const app = await running(t, {
    idp: (input, init) => {
      if (offline && new URL(input).pathname === '/token') throw new TypeError('sample-secret');
      return idp(input, init);
    },
  });
  const zh = { 'accept-language': 'zh-CN,zh;q=0.9' };
  const pages = [];
  const expect = async (res, status, title) => {
    assert.equal(res.status, status);
    assert.match(res.body, new RegExp('<title>' + title + '</title>'));
    pages.push(res);
  };
  await expect(await app.send('/oauth2/callback?state=<unsafe>', '', zh), 403, '登录链接已失效');
  await expect(await app.send('/?token=sample-secret', '', zh), 403, '链接不可用');
  const cancelled = await app.start();
  const url = new URL(cancelled.path, origin);
  url.searchParams.delete('code');
  url.searchParams.set('error', 'access_denied');
  url.searchParams.set('error_description', 'sample-secret');
  await expect(await app.send(url.pathname + url.search, cancelled.flow, zh), 403, '已取消登录');
  const denied = await app.start('denied');
  await expect(await app.send(denied.path, denied.flow, zh), 403, '没有访问权限');
  const unavailable = await app.start();
  offline = true;
  await expect(await app.send(unavailable.path, unavailable.flow, zh), 503, '暂时无法登录');
  for (const res of pages) {
    assert.match(res.body, /name="viewport"/);
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.doesNotMatch(res.body, /sample-secret|<unsafe>|__DSH_BOOT__|@example|<script/);
  }
  assert.deepEqual(app.warnings, ['dsh-sso-login: OIDC callback unavailable']);
});

test('a failure to create the DSH session is a retry page without details', async (t) => {
  const app = await running(t);
  app.ctx.connection.createPeer = () => {
    throw new Error('private detail');
  };
  const { flow, path } = await app.start();
  const res = await app.send(path, flow, crossSite);
  assert.equal(res.status, 503);
  assert.match(res.body, /Could not start a session/);
  assert.doesNotMatch(res.body + app.warnings.join(), /private detail/);
});

test('the settings API is for the administrator, checks the request and rejects stale edits', async (t) => {
  const app = await running(t);
  const admin = await app.login();
  const other = await app.login('other');
  assert.equal((await app.api('')).status, 403);
  assert.equal((await app.api(admin, undefined, { 'x-dsh-sso-login': '0' })).status, 403);
  assert.deepEqual(await (await app.api(other)).json(), { notice: 'adminOnly' });
  const reply = await app.api(admin);
  assert.equal(reply.headers.get('cache-control'), 'private, no-store');
  const { config, canDisableToken } = await reply.json();
  assert.equal(canDisableToken, true);
  assert.doesNotMatch(JSON.stringify(config), /secret/i);
  const { secret, ...visible } = sample;
  assert.deepEqual({ ...config, revision: '' }, { ...visible, revision: '', callback: origin + '/oauth2/callback' });
  const change = { ...config, secret: '', emails: ['user@example.org', 'guest@example.net'] };
  const status = async (...args) => (await app.api(...args)).status;
  assert.equal(await status(other, change), 403);
  assert.equal(await status(admin, change, { origin: 'null' }), 403);
  assert.equal(await status(admin, change, { 'content-type': 'text/plain' }), 415);
  assert.equal(await status(admin, JSON.stringify({ ...change, pad: 'x'.repeat(65536) })), 413);
  assert.equal(await status(admin, '{'), 400);
  assert.equal(await status(admin, { ...change, revision: 'old' }), 409);
  assert.equal(await status(admin, { ...change, emails: ['guest@example.net'] }), 400);
  assert.equal(await status(admin, { ...change, emails: ['user@example.org', '*@example.org'] }), 400);
  // Moving to another issuer or client needs the secret again.
  assert.equal(
    (await (await app.api(admin, { ...change, issuer: 'https://other.example.org' })).json()).error,
    'secret',
  );
  assert.equal((await (await app.api(admin, { ...change, clientId: 'another' })).json()).error, 'secret');

  const pending = await app.start('other');
  const otherPeer = app.peer(other);
  const results = await Promise.all([app.api(admin, change), app.api(admin, change)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(await status(admin, change), 409);
  assert.ok(otherPeer.signal.aborted);
  assert.equal(app.peer(other), undefined);
  assert.ok(app.peer(admin));
  assert.equal((await app.send(pending.path, pending.flow, crossSite)).status, 403);
  const file = join(app.dir, 'settings.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { ...sample, emails: change.emails });
  const removed = await app.start('other');
  assert.equal((await app.send(removed.path, removed.flow, crossSite)).status, 403);

  // A new secret signs everyone else out but keeps the editing administrator.
  const guest = await app.login('guest');
  assert.ok(app.peer(guest));
  const latest = (await (await app.api(admin)).json()).config;
  const saved = await app.api(admin, { ...latest, secret: 'new-client-secret' });
  assert.equal(saved.status, 200);
  assert.doesNotMatch(await saved.text(), /secret/);
  assert.equal(app.peer(guest), undefined);
  assert.ok(app.peer(admin));
});

test('an empty profile is set up by the token owner, who cannot turn token sign-in off', async (t) => {
  const app = await running(t, { settings: false });
  assert.ok(app.tokenOn());
  const owner = 'native=token';
  assert.equal((await app.api('')).status, 403);
  const { config, canDisableToken } = await (await app.api(owner)).json();
  assert.equal(canDisableToken, false);
  assert.deepEqual(config.emails, []);
  assert.equal(config.enabled, false);
  assert.equal(config.disableToken, false);
  const setup = {
    ...config,
    issuer,
    clientId: 'sample-client',
    secret: 'sample-secret',
    admin: 'User@example.org',
    emails: ['user@example.org'],
  };
  assert.equal((await app.api('', setup)).status, 403);
  assert.equal((await app.api(owner, { ...setup, disableToken: true })).status, 400);
  assert.equal((await app.api(owner, { ...setup, enabled: true, disableToken: true })).status, 400);
  const saved = await (await app.api(owner, setup)).json();
  assert.equal(saved.config.admin, 'user@example.org');
  assert.equal(saved.config.enabled, false);
  assert.doesNotMatch(JSON.stringify(saved), /sample-secret/);
  const enabled = await (await app.api(owner, { ...saved.config, secret: '', enabled: true })).json();
  assert.equal(enabled.config.enabled, true);
  assert.equal(enabled.config.disableToken, false);
  const refused = await app.api(owner, { ...enabled.config, secret: '', disableToken: true });
  assert.equal((await refused.json()).error, 'loginRequired');
  assert.ok(app.tokenOn());
  const disabled = await app.api(owner, { ...enabled.config, secret: '', enabled: false });
  assert.equal(disabled.status, 200);
  assert.equal(JSON.parse(await readFile(join(app.dir, 'settings.json'), 'utf8')).enabled, false);
  const reenabled = await (
    await app.api(owner, { ...(await disabled.json()).config, secret: '', enabled: true })
  ).json();
  assert.equal(reenabled.config.enabled, true);

  // The administrator, signed in through single sign-on, can turn it off.
  const admin = await app.login();
  const current = (await (await app.api(admin)).json()).config;
  assert.equal((await app.api(admin, { ...current, secret: '', disableToken: true })).status, 200);
  assert.equal(app.tokenOn(), false);
  assert.equal((await app.api(owner)).status, 403);
  assert.equal((await app.send('/?token=x')).status, 403);
});

test('without an HTTPS public URL settings can be saved but single sign-on stays off', async (t) => {
  const app = await fakeHost(t, { settings: false });
  app.ctx.webStartup.publicUrl = undefined;
  await app.apply();
  const owner = 'native=token';
  const { config } = await (await app.api(owner, undefined, { origin: 'http://' + host })).json();
  assert.equal(config.callback, '');
  const setup = {
    ...config,
    issuer,
    clientId: 'sample-client',
    secret: 'sample-secret',
    admin: 'user@example.org',
    emails: ['user@example.org'],
  };
  const headers = { origin: 'http://' + host };
  assert.equal((await (await app.api(owner, { ...setup, enabled: true }, headers)).json()).error, 'https');
  assert.equal((await app.api(owner, setup, headers)).status, 200);
  // Without single sign-on, DSH shows its own sign-in page.
  assert.ok((await app.send('/', '', { 'sec-fetch-mode': 'navigate' })).passed);
});

function useLoginTool(app, cookie) {
  const { hooks } = app;
  const headers = {
    cookie,
    ...(app.ctx.profileContext.name === 'web'
      ? { host, origin }
      : { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' }),
    'content-type': 'application/json',
    'x-dsh-sso-login': '1',
  };
  const path = '/api/dsh-sso-login/mcp';
  const review = '/api/dsh-sso-login/review';
  const mcp = (args, extra = {}) =>
    hooks[path](
      new Request(origin + path, {
        method: 'POST',
        headers: { ...headers, ...extra },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'sso_login', arguments: args },
        }),
      }),
    );
  const call = async (args) => {
    const response = await mcp(args);
    assert.equal(response.status, 200);
    const result = (await response.json()).result;
    assert.doesNotMatch(JSON.stringify(result), /sample-secret|__Host-|disableToken|access_token/);
    return JSON.parse(result.content[0].text);
  };
  const approve = (id, body, extra = {}) =>
    hooks[review](
      new Request(origin + review + '?callId=' + id, {
        method: body ? 'POST' : 'GET',
        headers: { ...headers, ...extra },
        body: body && JSON.stringify(body),
      }),
    );
  return { mcp, call, approve };
}

test('SSO MCP only admits administrators, protects the administrator and revokes removed users', async (t) => {
  const app = await running(t);
  const admin = await app.login();
  const other = await app.login('other');
  const { mcp, call } = useLoginTool(app, admin);
  for (const cookie of [other, '', 'native=token']) {
    assert.equal((await useLoginTool(app, cookie).mcp({ action: 'list_users' })).status, 403);
  }
  assert.equal((await mcp({ action: 'status' }, { origin: 'https://untrusted.example' })).status, 403);
  assert.equal((await mcp({ action: 'status' }, { 'x-dsh-sso-login': '' })).status, 403);
  assert.equal((await call({ action: 'status' })).enabled, true);
  assert.equal((await call({ action: 'remove_user', email: sample.admin })).error, 'adminLocked');
  assert.equal((await call({ action: 'configure', enabled: false })).error, 'loginRequired');
  assert.match((await call({ action: 'configure', issuer: 'https://another.example' })).error, /DSH Settings/);
  assert.equal((await call({ action: 'configure', secret: 'sample-secret' })).error, 'invalid');
  assert.equal((await call({ action: 'add_user', email: 'Guest@example.org' })).ok, true);
  assert.ok((await call({ action: 'list_users' })).emails.includes('guest@example.org'));
  assert.equal((await call({ action: 'add_user', email: 'guest@example.org' })).error, 'duplicate');
  const peer = app.peer(other);
  assert.equal((await call({ action: 'remove_user', email: sample.emails[1] })).ok, true);
  assert.ok(peer.signal.aborted);
  assert.ok(!app.peer(other));
  assert.equal(JSON.parse(await readFile(join(app.dir, 'settings.json'), 'utf8')).disableToken, true);
});

test('SSO native tool waits for an authenticated review and accepts a secret only in the form', async (t) => {
  const app = await running(t, { settings: false });
  const { tool } = app.hooks;
  assert.equal(tool.name, 'sso_login');
  const args = { action: 'configure', issuer, clientId: sample.clientId, admin: sample.admin };
  const exec = { callId: 'setup', signal: new AbortController().signal };
  const result = tool.execute(args, exec);
  const { approve, call } = useLoginTool(app, 'native=token');
  assert.equal((await call({ action: 'status' })).configured, false);
  assert.equal((await useLoginTool(app, '').approve('setup')).status, 403);
  const { id, revision, command, needsSecret } = await (await approve('setup')).json();
  assert.equal(needsSecret, true);
  assert.deepEqual(command, args);
  const confirmation = { id, revision, accept: true };
  assert.equal((await approve('setup', confirmation)).status, 400);
  assert.equal((await approve('setup', { ...confirmation, id: 'bogus' })).status, 409);
  assert.equal((await approve('setup', { ...confirmation, secret: sample.secret })).status, 200);
  assert.equal(JSON.parse(await result).ok, true);
  assert.doesNotMatch(await result, /secret/i);
  assert.equal((await approve('setup', confirmation)).status, 409);
  assert.equal((await call({ action: 'configure', enabled: true })).ok, true);
  assert.equal((await call({ action: 'status' })).enabled, true);
});

test('SSO reviews reject unprivileged accounts and stale requests, and cancellation leaves no pending change', async (t) => {
  const app = await running(t);
  const { tool } = app.hooks;
  const { approve, call } = useLoginTool(app, await app.login());
  const other = useLoginTool(app, await app.login('other'));
  const controller = new AbortController();
  const result = tool.execute(
    { action: 'add_user', email: 'test@example.org' },
    { callId: 'a', signal: controller.signal },
  );
  assert.equal((await other.approve('a')).status, 403);
  const { id, revision } = await (await approve('a')).json();
  const accept = { id, revision, accept: true };
  assert.equal((await other.approve('a', accept)).status, 403);
  assert.equal((await approve('a', accept, { origin: 'https://evil.example' })).status, 403);
  await call({ action: 'add_user', email: 'next@example.org' });
  assert.equal((await approve('a', accept)).status, 409);
  controller.abort();
  assert.equal(JSON.parse(await result).error, 'cancelled');
  assert.equal((await approve('a')).status, 409);
  assert.ok(!(await call({ action: 'list_users' })).emails.includes('test@example.org'));
});

test('desktop address changes require a restart and the bridge', async (t) => {
  const app = await running(t, { profile: 'desktop', settings: false });
  const { call } = useLoginTool(app, 'native=token');
  assert.equal((await call({ action: 'set_address', address: 'https://x.test/?token=test' })).error, 'invalid');
  assert.equal((await call({ action: 'set_address', address: origin })).restartRequired, true);
  assert.equal((await call({ action: 'status' })).address.saved, origin + '/');
  const standalone = await running(t, { profile: 'desktop', bridge: false, settings: false });
  assert.equal(standalone.hooks.tool, undefined);
});
