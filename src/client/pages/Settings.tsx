import * as React from 'react';
import { Button, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client';

import { settingsPath, type Access, type SaveError, type SaveRequest } from '../../shared';
import { Administration, type Editor } from '../components/Administration';
import { SettingsDialog } from '../components/SettingsDialog';
import type { ClientContext } from '../context';
import { getText } from '../locale';

export function Settings({ locale }: Pick<ClientContext, 'locale'>) {
  const text = React.useSyncExternalStore(
    (notify) => locale.subscribe(notify),
    () => getText(locale.getSnapshot().active),
  );
  const [access, setAccess] = React.useState<Access>();
  const [error, setError] = React.useState<SaveError>();
  const [saved, setSaved] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [editor, setEditor] = React.useState<Editor>();

  function edit(next?: Editor) {
    setSaved(false);
    setError(undefined);
    setEditor(next);
  }

  const admin = access && 'config' in access && { ...access, text, saving, save };

  function save(changes: Partial<SaveRequest>) {
    if (saving || !admin) return;
    const { callback, ...values } = admin.config;
    void update({ ...values, secret: '', ...changes });
  }

  async function update(body?: SaveRequest, signal?: AbortSignal) {
    setError(undefined);
    setSaved(false);
    setSaving(true);
    try {
      const response = await fetch(settingsPath, {
        method: body ? 'POST' : 'GET',
        headers: { 'X-DSH-SSO-Login': '1', 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
        signal,
        cache: 'no-store',
        redirect: 'error',
      });
      const data = await response.json();
      if (signal?.aborted) return;
      if (!response.ok) {
        setError(Object.hasOwn(text.errors, data?.error) ? data.error : 'network');
        return;
      }
      setEditor(undefined);
      setAccess(data);
      setSaved(!!body?.secret);
    } catch {
      if (!signal?.aborted) setError('network');
    } finally {
      if (!signal?.aborted) setSaving(false);
    }
  }

  React.useEffect(() => {
    const controller = new AbortController();
    void update(undefined, controller.signal);
    return () => controller.abort();
  }, []);

  const notice = error && (
    <div role="alert" className="row">
      <span>{error === 'invalid' && editor === 'add' ? text.invalidEmail : text.errors[error]}</span>
      {(!access || error === 'conflict' || error === 'forbidden') && (
        <Button size="sm" variant="outline" disabled={saving} onClick={() => void update()}>
          {text.reload}
        </Button>
      )}
    </div>
  );

  return (
    <section className="dsh-sso-login-settings">
      <h2>{text.title}</h2>
      {saved && <Toast text={text.saved} tone="success" onDone={() => setSaved(false)} />}
      {!editor && notice}
      {!access && !error && <p role="status">{text.loading}</p>}
      {access && 'notice' in access && <p>{text[access.notice]}</p>}
      {admin && <Administration {...admin} onOpen={edit} />}
      {admin && editor && <SettingsDialog {...admin} editor={editor} notice={notice} onCancel={() => edit()} />}
    </section>
  );
}
