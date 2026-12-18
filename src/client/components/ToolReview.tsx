import * as React from 'react';
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client';

import { reviewPath, type LoginAction, type Review, type SaveError } from '../../shared';
import type { ToolCall } from '../context';
import { text } from '../locale';

function details(command: LoginAction) {
  const { review, provider } = text;
  const field = (label: string, value?: string) =>
    value && (
      <label>
        {label}
        <bdi>{value}</bdi>
      </label>
    );
  switch (command.action) {
    case 'status':
      return review.status;
    case 'list_users':
      return review.list;
    case 'add_user':
      return review.add(command.email);
    case 'remove_user':
      return text.users.revoke(command.email);
    case 'set_address':
      return (
        <>
          {command.address || review.reset}
          <p>{text.address.restart}</p>
        </>
      );
    case 'configure':
      return (
        <>
          {field(provider.issuer, command.issuer)}
          {field(provider.clientId, command.clientId)}
          {field(provider.adminEmail, command.admin)}
          {command.enabled !== undefined && (command.enabled ? review.enable : review.disable)}
        </>
      );
  }
}

export function ToolReview({ phase, callId }: ToolCall) {
  const [request, setRequest] = React.useState<Review>();
  const [secret, setSecret] = React.useState('');
  const [error, setError] = React.useState<SaveError>();
  const [busy, setBusy] = React.useState(false);
  const pending = React.useRef<AbortController | undefined>(undefined);
  React.useEffect(() => () => pending.current?.abort(), [callId, phase]);

  async function send(accept?: boolean) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    const controller = new AbortController();
    pending.current = controller;
    const url = new URL(reviewPath.slice(1), document.baseURI);
    url.searchParams.set('callId', callId);
    try {
      const response = await fetch(url, {
        method: accept === undefined ? 'GET' : 'POST',
        headers: { 'X-DSH-SSO-Login': '1', 'Content-Type': 'application/json' },
        body:
          accept === undefined
            ? undefined
            : JSON.stringify({
                id: request?.id,
                revision: request?.revision,
                accept,
                secret: accept && request?.needsSecret ? secret : undefined,
              }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        cache: 'no-store',
        redirect: 'error',
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setError(Object.hasOwn(text.errors, data?.error) ? data.error : 'network');
        return;
      }
      setRequest(accept === undefined ? data : undefined);
    } catch {
      if (!controller.signal.aborted) setError('network');
    } finally {
      setSecret('');
      setBusy(false);
    }
  }

  if (phase !== 'start') return <span>{text.title}</span>;
  const notice = error && <p role="alert">{text.errors[error]}</p>;
  const removing = request?.command.action === 'remove_user';
  return (
    <div className="dsh-sso-login-form">
      <div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void send()}>
          {text.review.open}
        </Button>
      </div>
      {!request && notice}
      {request && (
        <Modal
          open
          title={text.title}
          className="dsh-sso-login-dialog"
          contentClassName="dsh-sso-login-content"
          backdropBlur={false}
          closeLabel={text.common.close}
          onClose={() => {
            if (!busy) {
              setSecret('');
              setRequest(undefined);
            }
          }}
          footer={
            <>
              <Button variant="outline" data-modal-autofocus="" disabled={busy} onClick={() => void send(false)}>
                {text.common.cancel}
              </Button>
              <Button
                variant="primary"
                className={removing ? 'dsh-sso-login-danger' : undefined}
                disabled={busy || (request.needsSecret && !secret.trim())}
                onClick={() => void send(true)}
              >
                {removing ? text.users.remove : text.review.confirm}
              </Button>
            </>
          }
        >
          <div className="dsh-sso-login-form">
            {details(request.command)}
            {request.needsSecret && (
              <label>
                {text.provider.secret}
                <Input
                  type="password"
                  value={secret}
                  autoComplete="new-password"
                  placeholder={text.provider.enterSecret}
                  disabled={busy}
                  onChange={(event) => setSecret(event.target.value)}
                />
                <small>{text.review.secret}</small>
              </label>
            )}
            {notice}
          </div>
        </Modal>
      )}
    </div>
  );
}
