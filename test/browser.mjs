// Real browser navigation across two different sites. Never override Origin or Referrer-Policy.
// Run after npm pack, with DSH_CLI as for dsh.mjs; CHROME_PATH and PLAYWRIGHT_MODULE are optional.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort, harness } from './harness.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core');
const root = await mkdtemp(join(tmpdir(), 'dsh-sso-login-browser-'));
let idp, server, browser;
let scenario = 'success';
const problems = [];

try {
  const key = join(root, 'key.pem');
  const cert = join(root, 'cert.pem');
  const subject = ['-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', ...subject], {
    stdio: 'pipe',
  });
  // The consent page links straight to the callback, so following it is a cross-site navigation.
  idp = createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    if (!req.url.startsWith('/authorize?')) return res.writeHead(404).end();
    const path = provider.callbackPath(new URL(req.url, issuer), scenario);
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end('<a id="authorize" href="' + origin + path + '">Mock consent</a>');
  }).listen(0, '127.0.0.1');
  await once(idp, 'listening');
  const port = await freePort();
  process.env.DSH_TEST_HOST = '127.0.0.1:' + port;
  process.env.DSH_TEST_ISSUER = 'https://localhost:' + idp.address().port;
  const provider = await import('./provider.mjs');
  const { origin, issuer } = provider;
  const settingsUrl = origin + '/api/dsh-sso-login/settings';
  server = harness(root, provider);
  await server.install({ settings: false });
  const tls = ['--tls-cert', cert, '--tls-key', key];
  const launchUrl = await server.launch(port, tls, '?token=');
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH,
    env: { HOME: root, PATH: process.env.PATH, TMPDIR: root },
    args: ['--no-first-run', '--disable-background-networking', '--disable-sync'],
  });
  async function context(options) {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'block', ...options });
    ctx.setDefaultTimeout(9000);
    await ctx.route('**/*', (route) =>
      [origin, issuer].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort(),
    );
    ctx.on('page', (page) => page.on('pageerror', (err) => problems.push(err.message)));
    return ctx;
  }
  async function consent(page) {
    const response = page.waitForResponse((r) => r.url().startsWith(origin + '/oauth2/callback?'));
    await page.locator('#authorize').click();
    return (await response).status();
  }
  async function signOut(page, lang) {
    const post = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().startsWith(origin + '/oauth2/sign_out'),
    );
    await page.locator('form button').click();
    const result = await post;
    assert.equal(await result.request().headerValue('origin'), origin);
    assert.equal(result.status(), 200);
    assert.equal(await page.locator('h1').textContent(), lang === 'zh' ? '已退出 DSH' : 'Signed out of DSH');
    assert.ok(!(await page.context().cookies(origin)).some((c) => c.name.startsWith('__Host-dsh_sso_')));
    assert.equal((await page.request.get(origin + '/', { maxRedirects: 0 })).status(), 302);
  }

  const desktop = await context({ locale: 'zh-CN', viewport: { width: 1160, height: 920 }, colorScheme: 'light' });
  const a = await desktop.newPage();
  const b = await desktop.newPage();
  assert.equal((await a.request.get(settingsUrl)).status(), 401);
  await a.goto(launchUrl);
  await a.waitForURL(origin + '/');
  const text = (value) => a.getByText(value, { exact: true });
  const menu = a.locator('[data-slot="sidebar.settings"] button[aria-haspopup="menu"]').first();
  // New DSH profiles may show onboarding and account dialogs after the sidebar appears.
  await a.addLocatorHandler(text('继续').last(), (button) => button.click(), { times: 1 });
  await a.addLocatorHandler(text('开始使用').first(), () => a.keyboard.press('Escape'), { noWaitAfter: true });

  const panel = a.getByRole('heading', { name: '单点登录', level: 2 }).locator('..');
  const action = (name) => panel.getByRole('button', { name, exact: true });
  const toggle = (name, checked) => panel.getByRole('switch', { name, checked });
  const dialog = (name) => a.getByRole('dialog', { name, exact: true });
  const button = (title, name) => dialog(title).getByRole('button', { name, exact: true });
  const field = (title, label) => dialog(title).getByLabel(label, { exact: true });
  async function openSettings() {
    // The account dialog can close the menu half-way.
    for (let i = 0; ; i++) {
      try {
        await menu.click();
        await text('设置').last().click({ timeout: 3000 });
        await text('单点登录').last().click({ timeout: 5000 });
        return await toggle('启用单点登录').waitFor();
      } catch (error) {
        if (i === 3) throw error;
      }
    }
  }
  async function openDialog(trigger, title = trigger) {
    await action(trigger).click();
    await dialog(title).waitFor();
  }

  // The token owner sets up the provider and turns single sign-on on.
  await openSettings();
  assert.ok(await toggle('启用单点登录').isDisabled());
  const setup = '配置身份服务';
  await openDialog('配置', setup);
  assert.equal(await dialog(setup).locator('input:placeholder-shown').count(), 4);
  await field(setup, 'Issuer URL').fill(issuer);
  await field(setup, 'Client ID').fill('sample-client');
  await field(setup, 'Client Secret').fill('sample-secret');
  await field(setup, '管理员邮箱').fill('user@example.org');
  await button(setup, '保存').click();
  await dialog(setup).waitFor({ state: 'detached' });
  await toggle('启用单点登录').click();
  await toggle('启用单点登录', true).waitFor();
  assert.equal(await toggle('停用令牌登录').isDisabled(), true);
  const tokenCookies = await desktop.cookies(origin);
  assert.ok(tokenCookies.some((c) => c.name.startsWith('dsh-auth-')));

  // Single sign-on, then sign-out also drops the token cookie.
  await a.goto(origin + '/oauth2/start');
  assert.equal(await consent(a), 200);
  await a.waitForURL(origin + '/');
  await a.goto(origin + '/oauth2/sign_out');
  await signOut(a, 'zh');
  assert.ok(!(await desktop.cookies(origin)).some((c) => c.name.startsWith('dsh-auth-')));

  // Two tabs that both reach the provider end up with one Strict session.
  await a.goto(origin + '/');
  await a.locator('#authorize').waitFor();
  await b.goto(origin + '/');
  assert.equal(await consent(a), 200);
  await a.waitForURL(origin + '/');
  const session = async () => (await desktop.cookies(origin)).find((c) => c.name === '__Host-dsh_sso_login');
  const first = await session();
  assert.equal(first.sameSite, 'Strict');
  assert.equal(await consent(b), 200);
  await b.waitForURL(origin + '/');
  assert.equal((await session()).value, first.value);
  await b.close();

  // Turning token sign-in off closes the startup link and old token cookies; turning it back on restores the link.
  await openSettings();
  await toggle('停用令牌登录').click();
  await toggle('停用令牌登录', true).waitFor();
  assert.equal((await a.request.get(launchUrl, { maxRedirects: 0 })).status(), 403);
  assert.equal((await a.request.get(origin + '/connect', { maxRedirects: 0 })).status(), 403);
  const previous = await context({ locale: 'zh-CN' });
  await previous.addCookies(tokenCookies);
  assert.equal((await previous.request.get(settingsUrl)).status(), 401);
  await previous.close();
  await toggle('停用令牌登录').click();
  await toggle('停用令牌登录', false).waitFor();
  const restored = await context({ locale: 'zh-CN' });
  for (let i = 0; i < 30; i++) {
    const check = await restored.request.get(launchUrl, { maxRedirects: 0 });
    if (check.status() === 303) break;
    await a.waitForTimeout(100);
  }
  assert.ok((await restored.cookies(origin)).some((c) => c.name.startsWith('dsh-auth-')));
  await restored.close();
  await toggle('停用令牌登录').click();
  await toggle('停用令牌登录', true).waitFor();

  // Allowed addresses: duplicates are refused, the administrator cannot be removed.
  const add = '添加邮箱';
  await openDialog(add);
  await field(add, '邮箱地址').fill('USER@example.org');
  assert.ok(await button(add, '添加').isDisabled());
  await dialog(add).getByRole('alert').waitFor();
  await a.keyboard.press('Escape');
  await dialog(add).waitFor({ state: 'detached' });
  const members = panel.getByRole('list', { name: '授权邮箱' });
  async function addUser(address) {
    await openDialog(add);
    assert.equal(await field(add, '邮箱地址').inputValue(), '');
    await field(add, '邮箱地址').fill(address);
    await button(add, '添加').click();
    await members.getByText(address).waitFor();
  }
  await addUser('guest@example.net');
  const owner = members.getByRole('listitem').filter({ hasText: 'user@example.org' });
  await owner.getByText('管理员').waitFor();
  assert.equal(await owner.getByRole('button').count(), 0);
  const longEmail = 'engineering.notifications@workspaces.example.org';
  await addUser(longEmail);
  for (const heading of ['身份服务', '登录方式', '授权邮箱']) {
    assert.ok(await panel.getByRole('heading', { name: heading, level: 3 }).isVisible());
  }

  // Another allowed address can sign in but only sees why it cannot change the settings.
  const guest = await context({ locale: 'en-US', colorScheme: 'dark' });
  const visitor = await guest.newPage();
  scenario = 'guest';
  await visitor.goto(origin + '/');
  assert.equal(await consent(visitor), 200);
  await visitor.waitForURL(origin + '/');
  scenario = 'success';
  const getAccess = () => visitor.request.get(settingsUrl, { headers: { 'X-DSH-SSO-Login': '1' } });
  assert.deepEqual(await (await getAccess()).json(), { notice: 'adminOnly' });

  // A failed provider edit keeps the draft until the dialog closes; reopening starts from the saved values.
  const edit = '编辑身份服务';
  await openDialog('编辑', edit);
  const secret = field(edit, 'Client Secret');
  assert.equal(await secret.inputValue(), '');
  await field(edit, 'Issuer URL').fill('http://draft.example.net');
  assert.equal(await secret.getAttribute('placeholder'), '重新输入 Client Secret');
  assert.ok(await button(edit, '保存').isDisabled());
  await secret.fill('draft-only');
  await button(edit, '保存').click();
  await dialog(edit).getByRole('alert').waitFor();
  assert.equal(await field(edit, 'Issuer URL').inputValue(), 'http://draft.example.net');
  await button(edit, '关闭').click();
  await openDialog('编辑', edit);
  assert.equal(await secret.inputValue(), '');
  assert.equal(await field(edit, 'Issuer URL').inputValue(), issuer);
  await secret.fill('sample-secret');
  await button(edit, '保存').click();
  await dialog(edit).waitFor({ state: 'detached' });
  assert.equal((await getAccess()).status(), 200);

  // Cancelling a removal changes nothing; confirming it ends the removed address's session at once.
  const removeGuest = '移除 guest@example.net';
  const remove = '移除邮箱？';
  await openDialog(removeGuest, remove);
  await button(remove, '取消').click();
  assert.equal((await getAccess()).status(), 200);
  await openDialog(removeGuest, remove);
  assert.equal(await dialog(remove).locator('form').innerText(), '移除 guest@example.net 将立即结束其所有登录会话。');
  await button(remove, '移除').click();
  await panel.getByText('guest@example.net', { exact: true }).waitFor({ state: 'detached' });
  assert.ok(await members.getByText(longEmail).isVisible());
  assert.equal((await getAccess()).status(), 401);
  await guest.close();

  // Signing in again issues a new session; cancelling sign-out keeps it.
  await a.goto(origin + '/oauth2/sign_out');
  await signOut(a, 'zh');
  await a.locator('main a').click();
  assert.equal(await consent(a), 200);
  await a.waitForURL(origin + '/');
  const current = (await session()).value;
  assert.notEqual(current, first.value);
  await a.goto(origin + '/oauth2/sign_out');
  await a.getByRole('link', { name: '取消' }).click();
  await a.waitForURL(origin + '/');
  assert.equal((await session()).value, current);
  await desktop.close();

  // After a restart, a phone gets the narrow sign-in pages.
  await server.stop();
  await server.launch(port, tls);
  const mobile = await context({
    locale: 'en-US',
    viewport: { width: 390, height: 844 },
    colorScheme: 'dark',
    isMobile: true,
    hasTouch: true,
  });
  const phone = await mobile.newPage();
  scenario = 'denied';
  await phone.goto(origin + '/?token=test');
  assert.equal(await phone.locator('h1').textContent(), 'This link is unavailable');
  await phone.goto(origin + '/');
  assert.equal(await consent(phone), 403);
  assert.equal(await phone.locator('h1').textContent(), 'Access denied');
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  scenario = 'success';
  await phone.locator('main a').click();
  assert.equal(await consent(phone), 200);
  await phone.waitForURL(origin + '/');
  await phone.goto(origin + '/oauth2/sign_out');
  await signOut(phone, 'en');
  assert.deepEqual(problems, []);
  console.log('DSH Web OK: setup, token sign-in, email access, sign-out, restart and mobile sign-in');
} catch (err) {
  server?.report();
  if (problems.length) console.error(problems);
  throw err;
} finally {
  await browser?.close();
  await server?.stop();
  idp?.close();
  idp?.closeAllConnections();
  await rm(root, { recursive: true, force: true });
}
