import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const code = await readFile(new URL('../dist/client.js', import.meta.url), 'utf8');
const baseURI = 'http://localhost/dsh/';
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// Just enough of React to render the section: hooks are kept per component position.
function createReact() {
  const cells = new Map();
  let hooks;
  let cursor;
  let effects = [];
  let ids = 0;
  const cell = (create) => (cursor < hooks.length ? hooks[cursor++] : (hooks[cursor++] = create()));
  const react = {
    Fragment: 'Fragment',
    createElement: (tag, props, ...children) => ({ tag, props: { ...props, children: children.flat() } }),
    useState(value) {
      const hook = cell(() => ({ value }));
      return [hook.value, (next) => (hook.value = next)];
    },
    useRef: (current) => cell(() => ({ current })),
    useId: () => cell(() => ({ id: ':r' + ids++ + ':' })).id,
    useEffect(effect, deps) {
      const hook = cell(() => ({}));
      if (hook.deps && deps.every((value, index) => value === hook.deps[index])) return;
      hook.deps = deps;
      effects.push(effect);
    },
    useSyncExternalStore: (_, snapshot) => snapshot(),
  };
  function render(node, path) {
    if (node === null || node === undefined || node === false || node === true) return [];
    if (typeof node !== 'object') return [String(node)];
    if (Array.isArray(node)) return node.flatMap((child, index) => render(child, path + '.' + index));
    if (typeof node.tag === 'function') {
      const key = path + ':' + node.tag.name;
      if (!cells.has(key)) cells.set(key, []);
      hooks = cells.get(key);
      cursor = 0;
      return render(node.tag(node.props), key);
    }
    const children = render(node.props.children, path + '/' + node.tag);
    if (node.tag === 'Fragment') return children;
    // Modal takes its buttons as an element prop.
    const footer = node.props.footer && {
      tag: 'footer',
      props: {},
      children: render(node.props.footer, path + '/footer'),
    };
    return [{ tag: node.tag, props: node.props, children, footer }];
  }
  return {
    react,
    render(element) {
      const tree = render(element, '');
      const pending = effects;
      effects = [];
      for (const effect of pending) effect();
      return tree[0];
    },
  };
}

async function load({ desktop = false, lang = 'zh', manager, fetch = async () => Response.json({}) } = {}) {
  const { react, render } = createReact();
  // Host components render as elements named after them.
  const primitives = new Proxy(
    {},
    { get: (_, key) => (key === 'useClipboardCopy' ? () => ({ copied: false, onCopy() {} }) : key) },
  );
  let plugin;
  const window = {
    __ModuleLoader__: {
      load: (definition) => (plugin = definition.factory((id) => (id === 'react' ? react : primitives))),
    },
  };
  if (desktop) window.dshDesktop = {};
  vm.runInNewContext(code, {
    window,
    document: { documentElement: { lang }, baseURI },
    fetch,
    URL,
    AbortController,
    AbortSignal,
  });
  let active = lang;
  const listeners = new Set();
  const registered = [];
  const ctx = {
    remote: { pluginManager: manager },
    slots: { inject: (_, register) => register(), register: (options, view) => registered.push({ options, view }) },
    locale: {
      getSnapshot: () => ({ active }),
      subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    },
  };
  plugin.apply(ctx);
  await flush();
  return {
    inject: Array.from(plugin.inject),
    registered,
    setLanguage(next) {
      active = next;
      for (const listener of listeners) listener();
    },
    render: (view, props = {}) => render(react.createElement(view, props)),
  };
}

const all = (node, match) =>
  typeof node !== 'object'
    ? []
    : [...(match(node) ? [node] : []), ...node.children.flatMap((child) => all(child, match))];
const text = (node) => (typeof node === 'string' ? node : node.children.map(text).join(''));
const button = (tree, label) => all(tree, (node) => node.tag === 'Button' && text(node) === label)[0];

const config = {
  revision: 'r1',
  issuer: 'https://sso.example.com',
  clientId: 'dsh-web',
  emails: ['user@example.org', 'guest@example.net'],
  callback: 'https://dsh.example.org/oauth2/callback',
  admin: 'user@example.org',
  enabled: false,
  disableToken: false,
};

// A fake settings API that records requests and answers with the queued replies.
function api(...replies) {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url: String(url), ...init, body: init.body && JSON.parse(init.body) });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return Response.json(reply.body, { status: reply.status ?? 200 });
  };
  return { requests, fetch };
}

test('the section is registered on both platforms before settings are requested', async () => {
  const { requests, fetch } = api();
  const desktop = await load({ desktop: true, fetch });
  assert.deepEqual(
    desktop.registered
      .filter(({ options }) => options.name.startsWith('settings.'))
      .map(({ options }) => options.order),
    [27, 27],
  );
  assert.deepEqual({ ...desktop.registered[2].options }, { name: 'tool.call.toolview', key: 'sso_login' });
  assert.ok(desktop.inject.includes('remote.pluginManager'));
  const client = await load({ fetch });
  assert.ok(!client.inject.includes('remote.pluginManager'));
  assert.deepEqual(requests, []);
  const [section, icon] = client.registered;
  assert.deepEqual(
    { ...section.options, label: section.options.label() },
    { name: 'settings.section', id: 'dsh-sso-login', order: 25, label: '单点登录' },
  );
  assert.deepEqual({ ...icon.options }, { name: 'settings.section.icon', id: 'dsh-sso-login', order: 25 });
  assert.equal(client.render(icon.view, { size: 16 }).tag, 'IconShieldOutlineMedium');
  client.setLanguage('en');
  assert.equal(section.options.label(), 'Single Sign-On');
});

const bridge = '@dsh-awesome/dsh-web-bridge';

async function bridgePage(manager, { desktop = true, status = 404, lang, after } = {}) {
  const { fetch, requests } = api({ status, body: {} }, after);
  const client = await load({ fetch, desktop, lang, manager });
  const tree = () => client.render(client.registered[0].view);
  tree();
  await flush();
  tree();
  await flush();
  return { tree, requests };
}

test('only an explicit click installs and enables Web Bridge, and an applied install opens settings', async () => {
  const calls = [];
  let finish;
  const { tree, requests } = await bridgePage(
    {
      listBundles: async (...args) => {
        assert.equal(args.length, 1);
        calls.push([...args[0].names]);
        return { ok: true, value: [] };
      },
      installBundle: (...args) => {
        calls.push([args[0], { ...args[1] }, ...args.slice(2)]);
        return new Promise((resolve) => (finish = resolve));
      },
    },
    { after: { body: { config, canDisableToken: false } } },
  );
  assert.deepEqual(calls, [[bridge]]);
  const install = button(tree(), '安装');
  assert.equal(install.props['aria-label'], '安装网页桥接');
  assert.equal(install.props.variant, 'outline');
  install.props.onClick();
  install.props.onClick();
  assert.equal(button(tree(), '正在安装…').props.disabled, true);
  assert.deepEqual(calls, [[bridge], [bridge, { enabled: true }]]);
  finish({ ok: true, value: { application: 'applied' } });
  await flush();
  assert.match(text(tree()), /身份服务/);
  assert.equal(requests.length, 2);
  assert.ok(requests.every((request) => request.method === 'GET' && request.headers['X-DSH-SSO-Login'] === '1'));
});

test('a disabled bridge is enabled without reinstalling and a pending restart is explained', async () => {
  const calls = [];
  const { tree } = await bridgePage(
    {
      listBundles: async () => ({ ok: true, value: [{ name: bridge, installed: true, enabled: false }] }),
      setBundleEnabled: async (...args) => {
        calls.push(args);
        return { ok: true, value: { application: 'restart-required' } };
      },
    },
    { lang: 'en' },
  );
  button(tree(), 'Enable').props.onClick();
  await flush();
  assert.deepEqual(calls, [[bridge, true]]);
  assert.match(text(tree()), /Restart DSH/);
  assert.equal(all(tree(), (node) => node.tag === 'Button').length, 0);
});

test('the desktop never offers to reinstall an enabled bridge or one it cannot inspect', async () => {
  for (const [result, hint] of [
    [{ ok: true, value: [{ name: bridge, installed: true, enabled: true }] }, /重启 DSH/],
    [{ ok: false }, /无法确认/],
    [{ ok: true, value: [{ name: bridge, installed: true, error: {} }] }, /无法确认/],
  ]) {
    const { tree } = await bridgePage({ listBundles: async () => result });
    assert.match(text(tree()), hint);
    assert.equal(button(tree(), '安装'), undefined);
  }
});

test('a failed install can be rechecked without displaying host diagnostics', async () => {
  const { tree } = await bridgePage(
    {
      listBundles: async () => ({ ok: true, value: [] }),
      installBundle: async () => ({ ok: true, value: { application: 'failed', error: { message: 'sensitive' } } }),
    },
    { after: { body: { config, canDisableToken: false } } },
  );
  button(tree(), '安装').props.onClick();
  await flush();
  assert.match(text(tree()), /未能启用/);
  assert.doesNotMatch(text(tree()), /sensitive/);
  button(tree(), '重新加载').props.onClick();
  await flush();
  assert.match(text(tree()), /身份服务/);
});

test('a browser 404, access denial or server failure never offers a desktop install', async () => {
  let reads = 0;
  const manager = {
    listBundles: async () => {
      reads++;
      return { ok: true, value: [] };
    },
  };
  for (const options of [{ desktop: false }, { status: 403 }, { status: 500 }]) {
    const { tree } = await bridgePage(manager, options);
    assert.doesNotMatch(text(tree()), /网页桥接/);
    assert.match(text(tree()), /无法连接|无权修改/);
  }
  assert.equal(reads, 0);
});

test('settings load relative to the document and a switch saves the shown values with an empty secret', async () => {
  const { requests, fetch } = api(
    { body: { config, canDisableToken: false } },
    { body: { config: { ...config, enabled: true }, canDisableToken: false } },
  );
  const client = await load({ fetch });
  const view = client.registered[0].view;
  const loading = client.render(view);
  assert.equal(all(loading, (node) => node.props.role === 'status')[0].props['aria-label'], '加载中…');
  await flush();
  assert.equal(requests[0].url, baseURI + 'api/dsh-sso-login/settings');
  assert.equal(requests[0].method, 'GET');
  assert.equal(requests[0].headers['X-DSH-SSO-Login'], '1');
  assert.equal(requests[0].cache, 'no-store');
  assert.equal(requests[0].redirect, 'error');

  const tree = client.render(view);
  assert.deepEqual(
    all(tree, (node) => node.tag === 'li').map((item) => text(item)),
    ['user@example.org管理员', 'guest@example.net'],
  );
  assert.equal(text(all(tree, (node) => node.tag === 'small')[0]), '2/100');
  const [enable, disableToken] = all(tree, (node) => node.tag === 'Switch');
  assert.equal(disableToken.props.disabled, true);
  enable.props.onChange(true);
  await flush();
  assert.equal(requests[1].method, 'POST');
  const { callback, ...values } = config;
  assert.deepEqual(requests[1].body, { ...values, secret: '', enabled: true });
  const saved = client.render(view);
  assert.equal(all(saved, (node) => node.tag === 'Switch')[0].props.checked, true);
  assert.equal(all(saved, (node) => node.tag === 'Toast').length, 0);
});

test('a failed save keeps the settings on screen and offers a reload only for stale or rejected edits', async () => {
  const { fetch } = api(
    { body: { config, canDisableToken: true } },
    { status: 400, body: { error: 'loginRequired' } },
    { status: 409, body: { error: 'conflict' } },
    new TypeError('offline'),
  );
  const client = await load({ fetch, lang: 'en' });
  const view = client.registered[0].view;
  client.render(view);
  await flush();
  const toggle = () => all(client.render(view), (node) => node.tag === 'Switch')[1].props.onChange(true);

  toggle();
  await flush();
  let tree = client.render(view);
  assert.equal(
    text(all(tree, (node) => node.props.role === 'alert')[0]),
    'Sign in with the administrator email through single sign-on first.',
  );
  assert.equal(button(tree, 'Reload'), undefined);
  assert.equal(button(tree, 'Retry'), undefined);
  toggle();
  await flush();
  tree = client.render(view);
  assert.ok(button(tree, 'Reload'));
  toggle();
  await flush();
  tree = client.render(view);
  assert.equal(text(all(tree, (node) => node.props.role === 'alert')[0]), 'Could not reach DSH. Try again.');
  assert.equal(all(tree, (node) => node.tag === 'li').length, 2);
});

test('setting up a new provider makes its administrator the first allowed address', async () => {
  const { requests, fetch } = api(
    { body: { config: { ...config, issuer: '', clientId: '', emails: [], admin: '' }, canDisableToken: false } },
    { body: { config, canDisableToken: false } },
  );
  const client = await load({ fetch });
  const view = client.registered[0].view;
  client.render(view);
  await flush();
  const configure = button(client.render(view), '配置');
  assert.equal(configure.props.variant, 'primary');
  configure.props.onClick();
  let dialog = all(client.render(view), (node) => node.tag === 'Modal')[0];
  assert.equal(dialog.props.title, '配置身份服务');
  const inputs = all(dialog, (node) => node.tag === 'Input');
  assert.deepEqual(
    inputs.map((input) => input.props.name),
    ['issuer', 'clientId', 'secret', 'admin'],
  );
  assert.equal(inputs[2].props.placeholder, '输入 Client Secret');
  const values = {
    issuer: ' https://sso.example.com ',
    clientId: 'dsh-web',
    secret: 'sample-secret',
    admin: 'User@example.org',
  };
  for (const name of Object.keys(values)) {
    const input = all(
      all(client.render(view), (node) => node.tag === 'Modal')[0],
      (node) => node.props.name === name,
    )[0];
    input.props.onChange({ target: { value: values[name] } });
  }
  dialog = all(client.render(view), (node) => node.tag === 'Modal')[0];
  assert.equal(button(dialog.footer, '保存').props.disabled, false);
  all(dialog, (node) => node.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(requests[1].body, {
    revision: 'r1',
    issuer: 'https://sso.example.com',
    clientId: 'dsh-web',
    secret: 'sample-secret',
    admin: 'user@example.org',
    emails: ['user@example.org'],
    enabled: false,
    disableToken: false,
  });
  const tree = client.render(view);
  assert.equal(all(tree, (node) => node.tag === 'Modal').length, 0);
  assert.equal(all(tree, (node) => node.tag === 'Toast')[0].props.text, '已保存');
});

test('removing an address asks first, with the safe choice focused', async () => {
  const { requests, fetch } = api(
    { body: { config, canDisableToken: true } },
    { body: { config, canDisableToken: true } },
  );
  const client = await load({ fetch });
  const view = client.registered[0].view;
  client.render(view);
  await flush();
  const remove = all(client.render(view), (node) => node.props['aria-label'] === '移除 guest@example.net')[0];
  remove.props.onClick();
  const dialog = all(client.render(view), (node) => node.tag === 'Modal')[0];
  assert.equal(dialog.props.title, '移除邮箱？');
  assert.equal(
    text(all(dialog, (node) => node.tag === 'form')[0]),
    '移除 guest@example.net 将立即结束其所有登录会话。',
  );
  assert.equal(button(dialog.footer, '取消').props['data-modal-autofocus'], '');
  all(dialog, (node) => node.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(requests[1].body.emails, ['user@example.org']);
});

test('a signed-in user who is not the administrator only sees why', async () => {
  const { fetch } = api({ body: { notice: 'adminOnly' } });
  const client = await load({ fetch });
  const view = client.registered[0].view;
  client.render(view);
  await flush();
  const tree = client.render(view);
  assert.equal(text(tree), '单点登录仅管理员可修改单点登录设置');
});

test('the desktop shows its public address, saves a new one for the next start and keeps token sign-in on', async () => {
  const local = 'http://127.0.0.1:3080/';
  const address = { saved: '', active: local, local };
  const desktop = { config: { ...config, callback: '' }, canDisableToken: false, address };
  const { requests, fetch } = api(
    { body: desktop },
    { status: 400, body: { error: 'address' } },
    { body: { ...desktop, address: { ...address, saved: 'https://dsh.example.org/' } } },
  );
  const client = await load({ fetch, desktop: true });
  const view = client.registered[0].view;
  client.render(view);
  await flush();
  let tree = client.render(view);
  const [card] = all(tree, (node) => node.tag === 'section' && text(node).startsWith('公开地址'));
  assert.equal(text(all(card, (node) => node.tag === 'dd')[0]), local);
  assert.equal(text(all(card, (node) => node.tag === 'p')[0]), '正在使用网页桥接的地址，单点登录需要 HTTPS 公开地址');
  assert.equal(all(tree, (node) => node.tag === 'Switch').length, 1);
  assert.match(text(tree), /请先设置 HTTPS 公开地址并重启 DSH/);

  all(tree, (node) => node.props['aria-label'] === '设置公开地址')[0].props.onClick();
  const field = () => all(client.render(view), (node) => node.props.name === 'address')[0];
  assert.equal(field().props.required, false);
  assert.equal(field().props['data-modal-autofocus'], '');
  const submit = () =>
    all(all(client.render(view), (node) => node.tag === 'Modal')[0], (node) => node.tag === 'form')[0].props.onSubmit({
      preventDefault() {},
    });
  field().props.onChange({ target: { value: 'https://dsh.example.org/dsh' } });
  submit();
  await flush();
  const dialog = all(client.render(view), (node) => node.tag === 'Modal')[0];
  assert.match(text(dialog), /请输入不带路径的 HTTPS 地址/);
  field().props.onChange({ target: { value: ' https://dsh.example.org ' } });
  submit();
  await flush();
  assert.equal(requests[2].url, baseURI + 'api/dsh-sso-login/address');
  assert.equal(requests[2].method, 'POST');
  assert.equal(requests[2].headers['X-DSH-SSO-Login'], '1');
  assert.deepEqual(requests[2].body, { revision: 'r1', address: 'https://dsh.example.org' });
  tree = client.render(view);
  assert.equal(all(tree, (node) => node.tag === 'Modal').length, 0);
  assert.match(text(tree), /https:\/\/dsh\.example\.org\/重启 DSH 后生效/);
});

test('while single sign-on is on, the disabled Edit of the public address says why on hover', async () => {
  const local = 'http://127.0.0.1:3080/';
  const address = { saved: 'https://dsh.example.org/', active: 'https://dsh.example.org/', local };
  const reply = (enabled) => ({ body: { config: { ...config, enabled }, canDisableToken: false, address } });
  for (const enabled of [true, false]) {
    const { fetch } = api(reply(enabled));
    const client = await load({ fetch });
    const view = client.registered[0].view;
    client.render(view);
    await flush();
    const tree = client.render(view);
    const [tip] = all(tree, (node) => node.tag === 'Tooltip' && node.props.label === '停用单点登录后才能修改');
    assert.equal(tip.props.disabled, !enabled);
    const edit = all(tip, (node) => node.tag === 'Button')[0];
    assert.equal(edit.props.disabled, enabled);
    assert.equal(edit.props['aria-description'], enabled ? '停用单点登录后才能修改' : undefined);
    assert.equal(all(tree, (node) => node.tag === 'p' && text(node) === '停用单点登录后才能修改').length, 0);
  }
});

test('tool review shows the server command, approves its id once and never sends secrets on cancellation', async () => {
  const review = {
    id: 'approval',
    revision: 'r3',
    command: { action: 'configure', issuer: config.issuer, clientId: config.clientId },
    needsSecret: true,
  };
  const { requests, fetch } = api({ body: review }, { body: { ok: true } });
  const client = await load({ fetch });
  const row = client.registered.find(({ options }) => options.key === 'sso_login').view;
  const render = () => client.render(row, { phase: 'start', callId: 'call:1' });
  button(render(), '查看单点登录请求').props.onClick();
  await flush();
  assert.equal(requests[0].url, baseURI + 'api/dsh-sso-login/review?callId=call%3A1');
  assert.equal(requests[0].headers['X-DSH-SSO-Login'], '1');
  const tree = render();
  assert.ok(text(tree).includes(config.issuer));
  const field = all(tree, (n) => n.tag === 'Input')[0];
  assert.equal(field.props.type, 'password');
  field.props.onChange({ target: { value: 'never-send' } });
  const modal = all(render(), (n) => n.tag === 'Modal')[0];
  button(modal.footer, '取消').props.onClick();
  await flush();
  assert.deepEqual(requests[1].body, { id: 'approval', revision: 'r3', accept: false });
  assert.equal(all(render(), (n) => n.tag === 'Modal').length, 0);
});
