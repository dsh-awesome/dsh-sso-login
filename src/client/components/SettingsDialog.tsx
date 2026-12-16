import * as React from 'react';
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client';

import type { SaveRequest } from '../../shared';
import type { AdminProps, Editor } from './Administration';

interface Props extends AdminProps {
  editor: Editor;
  notice: React.ReactNode;
  onCancel: () => void;
}

export function SettingsDialog({ config, editor, text, saving, notice, save, onCancel }: Props) {
  const formId = React.useId();
  const [draft, setDraft] = React.useState({
    issuer: config.issuer,
    clientId: config.clientId,
    secret: '',
    admin: config.admin,
    email: '',
  });
  const issuer = draft.issuer.trim();
  const clientId = draft.clientId.trim();
  const admin = draft.admin.trim().toLowerCase();
  const first = !config.admin;
  const changed = issuer !== config.issuer || clientId !== config.clientId;
  const removing = typeof editor === 'object';

  function field(name: keyof typeof draft, label: string, placeholder: string, type = 'text') {
    return (
      <label>
        {label}
        <Input
          name={name}
          type={type}
          data-modal-autofocus={name === 'issuer' || name === 'email' ? '' : undefined}
          disabled={saving}
          required
          value={draft[name]}
          autoComplete={name === 'secret' ? 'new-password' : 'off'}
          placeholder={placeholder}
          onChange={(event) => setDraft({ ...draft, [name]: event.target.value })}
        />
      </label>
    );
  }

  let title: string;
  let action: string;
  let fields: React.ReactNode;
  let changes: Partial<SaveRequest> | undefined;

  if (editor === 'provider') {
    title = first ? text.configureProvider : text.editProvider;
    action = text.save;
    if (issuer && clientId && admin && draft.secret.trim()) {
      changes = { issuer, clientId, admin, secret: draft.secret, emails: first ? [admin] : config.emails };
    }
    fields = (
      <>
        {field('issuer', 'Issuer URL', 'https://sso.example.com', 'url')}
        {field('clientId', 'Client ID', 'dsh-web')}
        {field(
          'secret',
          'Client Secret',
          first ? text.enterSecret : changed ? text.reenterSecret : text.secretHint,
          'password',
        )}
        {first && field('admin', text.adminEmail, 'admin@example.com', 'email')}
      </>
    );
  } else if (editor === 'add') {
    const email = draft.email.trim().toLowerCase();
    const duplicate = config.emails.includes(email);
    title = text.addUser;
    action = text.add;
    if (email && !duplicate) changes = { emails: [...config.emails, email] };
    fields = (
      <>
        {field('email', text.email, 'name@example.com', 'email')}
        {duplicate && <p role="alert">{text.duplicate}</p>}
      </>
    );
  } else {
    title = text.removeUser;
    action = text.confirm;
    changes = { emails: config.emails.filter((item) => item !== editor.remove) };
    fields = text.revoke(editor.remove);
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (changes && !saving) save(changes);
  }

  return (
    <Modal
      open
      title={title}
      closeLabel={text.close}
      onClose={() => {
        if (!saving) onCancel();
      }}
      backdropBlur={false}
      className="dsh-sso-dialog"
      contentClassName="dsh-sso-content"
      footer={
        <>
          <Button
            variant="outline"
            data-modal-autofocus={removing ? '' : undefined}
            disabled={saving}
            onClick={onCancel}
          >
            {text.cancel}
          </Button>
          <Button
            form={formId}
            type="submit"
            variant="primary"
            className={removing ? 'dsh-sso-danger' : undefined}
            disabled={saving || !changes}
          >
            {action}
          </Button>
        </>
      }
    >
      <form id={formId} className="dsh-sso-form" onSubmit={submit}>
        {fields}
        {notice}
      </form>
    </Modal>
  );
}
