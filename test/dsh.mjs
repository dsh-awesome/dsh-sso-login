// Run after npm pack. DSH_CLI is the absolute path to @deepseek-ai/dsh/lib/bin.js.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as provider from './provider.mjs';
import { freePort, harness } from './harness.mjs';

const { callbackPath, host, origin } = provider;
const root = await mkdtemp(join(tmpdir(), 'dsh-sso-test-'));
const { install, launch, stop, report } = harness(root, provider);
const address = { host: '127.0.0.1', port: 0 };

function send(path, cookie = '', method = 'GET', extra = {}) {
  return new Promise((accept, reject) => {
    const req = request(
      { ...address, path, method, headers: { Host: host, Cookie: cookie, ...extra }, agent: false },
      (res) => {
        let body = '';
        res.setEncoding('utf8').on('data', (s) => (body += s));
        res.on('end', () => accept({ status: res.statusCode, headers: res.headers, body }));
        res.on('error', reject);
      },
    );
    req.on('error', reject).on('upgrade', (res, socket) => accept({ status: res.statusCode, socket }));
    req.setTimeout(5000, () => req.destroy(new Error('HTTP request timed out')));
    req.end();
  });
}

const upgrade = (session) =>
  send('/api/remote.mux', session, 'GET', {
    Origin: origin,
    Upgrade: 'websocket',
    Connection: 'Upgrade',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  });

try {
  await install();
  address.port = await freePort();
  await launch(address.port);
  assert.equal((await send('/')).headers.location, '/oauth2/start');
  assert.equal((await send('/?token=invalid')).status, 403);
  assert.equal((await send('/connect')).status, 403);
  assert.equal((await send('/api/test', '', 'GET', { 'X-Auth-Request-Email': 'user@example.org' })).status, 401);
  assert.equal((await upgrade('')).status, 401);

  async function login(scenario) {
    const start = await send('/oauth2/start');
    assert.equal(start.status, 302);
    const flow = start.headers['set-cookie'][0].split(';')[0];
    return send(callbackPath(start.headers.location, scenario), flow, 'GET', {
      'Sec-Fetch-Site': 'cross-site',
      'Sec-Fetch-Mode': 'navigate',
    });
  }
  assert.equal((await login('denied')).status, 403);
  const success = await login('success');
  assert.equal(success.status, 200);
  const session = success.headers['set-cookie'][1].split(';')[0];
  const home = await send('/', session);
  assert.equal(home.status, 200);
  assert.match(home.body, /__DSH_BOOT__/);
  assert.equal((await send('/api/test', session)).status, 404);
  const ws = await upgrade(session);
  assert.equal(ws.status, 101);
  ws.socket.resume();
  const closed = once(ws.socket, 'close');
  assert.equal((await send('/oauth2/sign_out', session, 'POST', { Origin: origin })).status, 200);
  await Promise.race([closed, delay(3000, null, { ref: false }).then(() => assert.fail('WebSocket still open'))]);
  assert.equal((await send('/api/test', session)).status, 401);
  assert.equal((await upgrade(session)).status, 401);
  await stop();
  await rm(join(root, 'client-secret'));
  address.port = await freePort();
  await launch(address.port, [], 'client-secret');
  assert.equal((await send('/')).status, 401);
  assert.equal((await send('/?login=qr')).status, 401);
  assert.equal((await send('/api/test', session)).status, 401);
  assert.equal((await upgrade(session)).status, 401);
  console.log('DSH Web OK — offline install, OIDC, HTML, API, WebSocket, logout, missing secret');
} catch (e) {
  report();
  throw e;
} finally {
  await stop();
  await rm(root, { recursive: true, force: true });
}
