// Run after npm pack. DSH_CLI is the absolute path to @deepseek-ai/dsh/lib/bin.js.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { freePort, harness } from './harness.mjs';
import * as provider from './provider.mjs';

const root = await mkdtemp(join(tmpdir(), 'dsh-sso-test-'));
const server = harness(root, provider);
let port;

// Talks to DSH directly as if through the HTTPS proxy for `provider.host`.
function send(path, cookie = '', method = 'GET', headers = {}) {
  return new Promise((accept, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: { Host: provider.host, Cookie: cookie, ...headers },
        agent: false,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8').on('data', (chunk) => (body += chunk));
        res.on('end', () => accept({ status: res.statusCode, headers: res.headers, body }));
      },
    );
    req.on('error', reject).on('upgrade', (res, socket) => accept({ status: res.statusCode, socket }));
    req.setTimeout(5000, () => req.destroy(new Error('HTTP request timed out')));
    req.end();
  });
}

const websocket = (cookie) =>
  send('/api/remote.mux', cookie, 'GET', {
    Origin: provider.origin,
    Upgrade: 'websocket',
    Connection: 'Upgrade',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  });

async function signIn(scenario) {
  const start = await send('/oauth2/start');
  assert.equal(start.status, 302);
  const flow = start.headers['set-cookie'][0].split(';')[0];
  const crossSite = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' };
  return send(provider.callbackPath(start.headers.location, scenario), flow, 'GET', crossSite);
}

try {
  await server.install();
  port = await freePort();
  await server.launch(port);
  assert.equal((await send('/')).headers.location, '/oauth2/start');
  assert.equal((await send('/?token=invalid')).status, 403);
  assert.equal((await send('/connect')).status, 403);
  assert.equal((await send('/api/test')).status, 401);
  assert.equal((await websocket('')).status, 401);

  assert.equal((await signIn('denied')).status, 403);
  const success = await signIn('success');
  assert.equal(success.status, 200);
  const session = success.headers['set-cookie'][1].split(';')[0];
  const home = await send('/', session);
  assert.equal(home.status, 200);
  assert.match(home.body, /__DSH_BOOT__/);
  assert.equal((await send('/api/test', session)).status, 404);
  const ws = await websocket(session);
  assert.equal(ws.status, 101);
  ws.socket.resume();
  const closed = once(ws.socket, 'close');
  assert.equal((await send('/oauth2/sign_out', session, 'POST', { Origin: provider.origin })).status, 200);
  await Promise.race([closed, delay(3000, null, { ref: false }).then(() => assert.fail('WebSocket still open'))]);
  assert.equal((await send('/api/test', session)).status, 401);
  assert.equal((await websocket(session)).status, 401);

  // A plugin that fails to start leaves no way in: token sign-in needs the plugin's dshSsoToken.
  await server.stop();
  await provider.settings(root, { secret: '' });
  port = await freePort();
  await server.launch(port, [], 'invalid secret');
  assert.equal((await send('/')).status, 401);
  assert.equal((await send('/?login=qr')).status, 401);
  assert.equal((await send('/api/test', session)).status, 401);
  assert.equal((await websocket(session)).status, 401);
  console.log('DSH Web OK: offline install, OIDC, HTML, API, WebSocket, logout, missing secret');
} catch (error) {
  server.report();
  throw error;
} finally {
  await server.stop();
  await rm(root, { recursive: true, force: true });
}
