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

// `probe` is the status of the request without the plugin header that decides whether the section is registered.
async function load({ desktop = false, lang = 'zh', probe = 200, fetch = async () => Response.json({}) } = {}) {
  const probes = [];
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
    fetch: (url, init) =>
      !init.headers
        ? (probes.push({ url: String(url), ...init }), Promise.resolve(new Response(null, { status: probe })))
        : fetch(url, init),
    URL,
    AbortController,
    AbortSignal,
  });
  let active = lang;
  const listeners = new Set();
  const registered = [];
  const ctx = {
    slots: { inject: (_, register) => register(), register: (options, view) => registered.push({ options, view }) },
    locale: {
      getSnapshot: () => ({ active }),
      subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    },
  };
  plugin.apply(ctx);
  await flush();
  return {
    probes,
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

test('the section is registered in the browser where the settings route answers, beside remote connection', async () => {
  const window = await load({ desktop: true });
  assert.deepEqual([window.registered, window.probes], [[], []]);
  assert.deepEqual((await load({ probe: 404 })).registered, []);
  const client = await load({ probe: 403 });
  assert.equal(client.probes[0].url, baseURI + 'api/dsh-sso-login/settings');
  assert.equal(client.probes[0].redirect, 'error');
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
  const client = await load({ fetch });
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
