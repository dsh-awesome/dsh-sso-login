// Runs the packed plugin in a real DSH Web under a throwaway HOME. Shared by dsh.mjs and browser.mjs.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };

const cli = process.env.DSH_CLI;
assert.ok(cli, 'Set DSH_CLI to the DSH CLI JavaScript entry');

export async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

export function harness(root, { host, origin, issuer, settings }) {
  const options = {
    cwd: root,
    env: {
      HOME: root,
      PATH: process.env.PATH,
      DSH_HOME: join(root, '.dsh'),
      DSH_SSO_DIR: root,
      DSH_TEST_HOST: host,
      DSH_TEST_ISSUER: issuer,
    },
  };
  let child;
  let logs = '';

  async function install({ settings: initialize = true } = {}) {
    if (initialize) await settings(root);
    const archive = resolve('artifacts', pkg.name.slice(1).replace('/', '-') + '-' + pkg.version + '.tgz');
    execFileSync(process.execPath, [cli, 'plugin', '--profile', 'web', 'add', '--offline', archive], options);
    // Host plugins the login tests do not need, which would otherwise export telemetry or start helpers.
    const unused = ['session-telemetry-otel', 'cua-runtime', 'ui-cua', 'session-log-download'];
    await writeFile(join(root, 'test.yml'), unused.map((id) => `- id: ${id}\n  disabled: true\n`).join(''));
  }

  // Resolves once `ready` appears in the output; with `?token=` it returns the printed sign-in link.
  async function launch(port, args = [], ready = 'dsh sso: ' + origin + '/') {
    logs = '';
    const mock = fileURLToPath(new URL('./mock-fetch.mjs', import.meta.url));
    const web = ['web', '--patch', './test.yml', '--no-open', '--host', '127.0.0.1', '--port', String(port)];
    const site = ['--public-url', origin + '/', '--trusted-host', host];
    child = spawn(process.execPath, ['--import', mock, cli, ...web, ...site, ...args], options);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (logs += chunk));
    for (let i = 0; i < 150 && child.exitCode === null && !logs.includes(ready); i++) await delay(100);
    assert.ok(logs.includes(ready), 'Missing startup message: ' + ready);
    assert.ok(!logs.includes('sample-secret'));
    if (ready === '?token=') return logs.match(/https?:\/\/\S+\?token=\S+/)[0];
    assert.ok(!logs.includes('?token='));
  }

  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, 'exit');
    child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await exit;
    clearTimeout(timer);
  }

  return {
    install,
    launch,
    stop,
    logs: () => logs,
    report: () => console.error(logs.replace(/token=\S+/g, 'token=REDACTED').slice(0, 3600)),
  };
}
