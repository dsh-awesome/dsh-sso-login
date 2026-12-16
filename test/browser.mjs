// Real browser navigation across two different sites. Never override Origin or Referrer-Policy.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort, harness } from './harness.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core');
const root = await mkdtemp(join(tmpdir(), 'dsh-sso-browser-'));
let idp, server, browser;
let scenario = 'success';
const problems = [];

try {
  const key = join(root, 'key.pem');
  const cert = join(root, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-keyout',
      key,
      '-out',
      cert,
      '-subj',
      '/CN=127.0.0.1',
    ],
    { cwd: root, stdio: 'pipe' },
  );
  idp = createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    if (!req.url.startsWith('/authorize?')) {
      res.writeHead(404).end();
      return;
    }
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
  await server.install(process.argv.slice(2), false);
  const launchUrl = await server.launch(port, ['--tls-cert', cert, '--tls-key', key], '?token=');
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
    ctx.on('page', (page) => {
      page.on('pageerror', (err) => problems.push(err.message));
      page.on('console', (msg) => {
        if (/waiting for service|dsh-sso-login: pending/i.test(msg.text())) problems.push(msg.text());
      });
    });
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
  assert.equal((await a.request.get(origin + '/oauth2/setup')).status(), 404);
  await a.goto(launchUrl);
  await a.waitForURL(origin + '/');
  const text = (value) => a.getByText(value, { exact: true });
  const menu = a.locator('[data-slot="sidebar.settings"] button[aria-haspopup="menu"]').first();
  // New DSH profiles may show onboarding and account dialogs after the sidebar appears.
  await a.addLocatorHandler(text('继续').last(), (button) => button.click(), { times: 1 });
  await a.addLocatorHandler(text('开始使用').first(), () => a.keyboard.press('Escape'));

  const panel = a.locator('.dsh-sso-login-settings');
  const action = (name) => panel.getByRole('button', { name, exact: true });
  const toggle = (name, checked) => panel.getByRole('switch', { name, checked });
  const dialog = a.locator('.dsh-sso-dialog');
  const button = (name) => dialog.getByRole('button', { name, exact: true });
  const field = (name) => dialog.locator('input[name=' + name + ']');
  async function openSettings() {
    await menu.click();
    await text('设置').last().click();
    await text('单点登录').last().click();
    await toggle('启用单点登录').waitFor();
  }
  async function openDialog(trigger, title = trigger) {
    await action(trigger).click();
    await a.getByRole('dialog', { name: title, exact: true }).waitFor();
    assert.equal(await panel.locator('input:not([role=switch]), form').count(), 0);
  }
  await openSettings();
  assert.ok(await toggle('启用单点登录').isDisabled());
  await openDialog('配置', '配置身份服务');
  assert.equal(await dialog.locator('input:placeholder-shown').count(), 4);
  await field('issuer').fill(issuer);
  await field('clientId').fill('sample-client');
  await field('secret').fill('sample-secret');
  await field('admin').fill('user@example.org');
  await button('保存').click();
  await dialog.waitFor({ state: 'detached' });
  await toggle('启用单点登录').click();
  await toggle('启用单点登录', true).waitFor();
  assert.doesNotMatch(await panel.innerText(), /登录会话|使用单点登录|退出登录/);
  assert.equal(await toggle('禁用 Token 登录').isDisabled(), true);
  const tokenCookies = await desktop.cookies(origin);
  assert.ok(tokenCookies.some((c) => c.name.startsWith('dsh-auth-')));
  await a.goto(origin + '/oauth2/start');
  assert.equal(await consent(a), 200);
  await a.waitForURL(origin + '/');
  await a.goto(origin + '/oauth2/sign_out');
  await signOut(a, 'zh');
  assert.ok(!(await desktop.cookies(origin)).some((c) => c.name.startsWith('dsh-auth-')));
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
  await text('插件').first().click();
  await text('单点登录').first().click();
  await text('包含的组件').first().waitFor();
  assert.equal(
    await a.locator('.dsh-sso-login-settings, [data-slot="plugins.bundle.config"] [data-slot-item]').count(),
    0,
  );
  // DSH also renders the package README, which describes these settings.
  assert.equal(await a.getByRole('switch', { name: '禁用 Token 登录' }).count(), 0);
  assert.equal(await a.getByText(/^(Token 认证|登录会话)$/).count(), 0);

  await openSettings();
  await toggle('禁用 Token 登录').click();
  await toggle('禁用 Token 登录', true).waitFor();
  assert.equal((await a.request.get(launchUrl, { maxRedirects: 0 })).status(), 403);
  assert.equal((await a.request.get(origin + '/connect', { maxRedirects: 0 })).status(), 403);
  const previous = await context({ locale: 'zh-CN' });
  await previous.addCookies(tokenCookies);
  assert.equal((await previous.request.get(settingsUrl)).status(), 401);
  await previous.close();
  await toggle('禁用 Token 登录').click();
  await toggle('禁用 Token 登录', false).waitFor();
  const restored = await context({ locale: 'zh-CN' });
  for (let i = 0; i < 30; i++) {
    const check = await restored.request.get(launchUrl, { maxRedirects: 0 });
    if (check.status() === 303) break;
    await a.waitForTimeout(100);
  }
  assert.ok((await restored.cookies(origin)).some((c) => c.name.startsWith('dsh-auth-')));
  await restored.close();
  await toggle('禁用 Token 登录').click();
  await toggle('禁用 Token 登录', true).waitFor();
  await openDialog('添加用户');
  const email = field('email');
  await email.fill('USER@example.org');
  assert.ok(await button('添加').isDisabled());
  await dialog.getByRole('alert').waitFor();
  await a.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  const members = panel.getByRole('list', { name: '授权邮箱' });
  async function addUser(address) {
    await openDialog('添加用户');
    assert.equal(await email.inputValue(), '');
    await email.fill(address);
    await button('添加').click();
    await members.getByText(address).waitFor();
  }
  await addUser('guest@example.net');
  const owner = members.getByRole('listitem').filter({ hasText: 'user@example.org' });
  await owner.getByText('管理员').waitFor();
  assert.equal(await owner.getByRole('button').count(), 0);
  const longEmail = 'engineering.notifications@workspaces.example.org';
  await addUser(longEmail);
  const guest = await context({ locale: 'en-US', colorScheme: 'dark' });
  const visitor = await guest.newPage();
  scenario = 'guest';
  await visitor.goto(origin + '/');
  assert.equal(await consent(visitor), 200);
  await visitor.waitForURL(origin + '/');
  scenario = 'success';
  const getAccess = () => visitor.request.get(settingsUrl, { headers: { 'X-DSH-SSO-Login': '1' } });
  assert.deepEqual(await (await getAccess()).json(), { notice: 'adminOnly' });
  assert.equal(await panel.locator('section > .card').count(), 3);

  const guestRow = members.getByRole('listitem').filter({ hasText: 'guest@example.net' });
  const removeGuest = '移除 guest@example.net';
  const trash = action(removeGuest);
  const background = (element) => element.evaluate((el) => getComputedStyle(el).backgroundColor);
  const rowBackground = await background(guestRow);
  const idleBackground = await background(trash);
  await guestRow.hover();
  assert.equal(await background(guestRow), rowBackground);
  assert.equal(await background(trash), idleBackground);
  await trash.hover();
  await a.getByRole('tooltip').getByText('移除用户').waitFor();
  assert.notEqual(await background(trash), idleBackground);
  assert.equal(await background(guestRow), rowBackground);
  const size = a.viewportSize();
  await a.emulateMedia({ colorScheme: 'dark' });
  await a.setViewportSize({ width: 390, height: 844 });
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  assert.ok(await members.getByText(longEmail).evaluate((el) => el.scrollWidth <= el.clientWidth));
  await openDialog('编辑', '编辑身份服务');
  await a.setViewportSize({ width: 640, height: 360 });
  await field('secret').scrollIntoViewIfNeeded();
  assert.ok(await button('保存').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight));
  await a.setViewportSize(size);
  await a.emulateMedia({ colorScheme: 'light' });
  const secret = field('secret');
  assert.equal(await secret.inputValue(), '');
  await field('issuer').fill('http://draft.example.net');
  assert.equal(await secret.getAttribute('placeholder'), '请重新输入客户端密钥');
  assert.ok(await button('保存').isDisabled());
  await secret.fill('draft-only');
  await button('保存').click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(await field('issuer').inputValue(), 'http://draft.example.net');
  await button('关闭').click();
  await openDialog('编辑', '编辑身份服务');
  assert.equal(await secret.inputValue(), '');
  assert.equal(await field('issuer').inputValue(), issuer);
  await secret.fill('sample-secret');
  await button('保存').click();
  await secret.waitFor({ state: 'detached' });
  assert.equal((await getAccess()).status(), 200);
  await openDialog(removeGuest, '移除用户');
  await button('取消').click();
  assert.equal((await getAccess()).status(), 200);
  await openDialog(removeGuest, '移除用户');
  assert.equal(await dialog.locator('form').innerText(), '移除 guest@example.net 将立即结束其所有登录会话。');
  await button('确认移除').click();
  await panel.getByText('guest@example.net', { exact: true }).waitFor({ state: 'detached' });
  assert.ok(await members.getByText(longEmail).isVisible());
  assert.equal((await getAccess()).status(), 401);
  await guest.close();
  await a.goto(origin + '/oauth2/sign_out');
  await signOut(a, 'zh');
  await a.locator('main a').click();
  assert.equal(await consent(a), 200);
  await a.waitForURL(origin + '/');
  const original = (await session()).value;
  assert.notEqual(original, first.value);
  await a.goto(origin + '/oauth2/sign_out');
  await a.getByRole('link', { name: '取消' }).click();
  await a.waitForURL(origin + '/');
  assert.equal((await session()).value, original);
  await desktop.close();

  await server.stop();
  await server.launch(port, ['--tls-cert', cert, '--tls-key', key]);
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
  console.log('DSH Web OK — setup, token sign-in, email access, sign-out, restart and mobile layout');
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
