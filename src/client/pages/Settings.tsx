import * as React from 'react';
import { StateDot, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client';

import { addressPath, settingsPath, type Access, type SaveError, type SaveRequest } from '../../shared';
import { Administration } from '../components/Administration';
import { Notice } from '../components/Notice';
import { SettingsDialog, type Editor } from '../components/SettingsDialog';
import { WebBridge } from '../components/WebBridge';
import type { PluginManager } from '../context';
import { text } from '../locale';

// Longer than the server's 10 s OpenID discovery timeout.
const requestTimeout = 30_000;

export function Settings({ manager }: { manager?: PluginManager }) {
  const lifetime = React.useRef<AbortController>(undefined);
  const [needsBridge, setNeedsBridge] = React.useState(false);
  const [access, setAccess] = React.useState<Access>();
  const [error, setError] = React.useState<SaveError>();
  const [saved, setSaved] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [editor, setEditor] = React.useState<Editor>();
  const admin = access && 'config' in access ? access : undefined;

  function open(next?: Editor) {
    setSaved(false);
    setError(undefined);
    setEditor(next);
  }

  function save(changes: Partial<SaveRequest>) {
    if (!admin) return;
    const { callback, ...values } = admin.config;
    void update({ ...values, secret: '', ...changes });
  }

  function move(address: string) {
    if (admin) void update({ revision: admin.config.revision, address }, addressPath);
  }

  async function update(body?: SaveRequest | { revision: string; address: string }, path = settingsPath) {
    const signal = AbortSignal.any([lifetime.current!.signal, AbortSignal.timeout(requestTimeout)]);
    setNeedsBridge(false);
    setError(undefined);
    setSaved(false);
    setSaving(true);
    try {
      const response = await fetch(new URL(path.slice(1), document.baseURI), {
        method: body ? 'POST' : 'GET',
        headers: { 'X-DSH-SSO-Login': '1', 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
        signal,
        cache: 'no-store',
        redirect: 'error',
      });
      const data = await response.json().catch(() => undefined);
      if (lifetime.current!.signal.aborted) return;
      if (!response.ok) {
        // The desktop host registers these routes only while Web Bridge is running.
        if (!body && manager && response.status === 404) {
          setAccess(undefined);
          setNeedsBridge(true);
          return;
        }
        const code = data?.error ?? (response.status === 401 || response.status === 403 ? 'forbidden' : 'network');
        setError(Object.hasOwn(text.errors, code) ? code : 'network');
        return;
      }
      setEditor(undefined);
      setAccess(data);
      setSaved(!!body && 'secret' in body && !!body.secret);
    } catch {
      if (!lifetime.current!.signal.aborted) setError('network');
    } finally {
      if (!lifetime.current!.signal.aborted) setSaving(false);
    }
  }

  React.useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void update();
    return () => controller.abort();
  }, []);

  const reload = error === 'conflict' || error === 'forbidden';
  const message =
    error &&
    (error === 'invalid' && editor === 'add'
      ? text.users.invalidEmail
      : error === 'https' && admin?.address
        ? text.address.missing
        : text.errors[error]);
  const action =
    !access || reload
      ? { label: reload ? text.common.reload : text.common.retry, disabled: saving, onClick: () => void update() }
      : undefined;

  return (
    <section className="dsh-sso-login-settings">
      <h2>{text.title}</h2>
      {saved && <Toast text={text.common.saved} tone="success" onDone={() => setSaved(false)} />}
      {!editor && message && <Notice block message={message} action={action} />}
      {needsBridge && manager && <WebBridge manager={manager} reload={() => void update()} />}
      {!access && !error && !needsBridge && (
        <div className="dsh-sso-login-loading" role="status" aria-label={text.common.loading}>
          <StateDot state="ongoing" />
        </div>
      )}
      {access && 'notice' in access && <p>{text.adminOnly}</p>}
      {admin && (
        <Administration
          config={admin.config}
          canDisableToken={admin.canDisableToken}
          address={admin.address}
          saving={saving}
          save={save}
          onOpen={open}
        />
      )}
      {admin && editor && (
        <SettingsDialog
          config={admin.config}
          editor={editor}
          saving={saving}
          notice={message && <Notice message={message} action={action} />}
          address={admin.address?.saved}
          save={save}
          move={move}
          onCancel={() => open()}
        />
      )}
    </section>
  );
}
