import * as React from 'react';
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client';

import type { LoginConfig, SaveRequest } from '../../shared';
import { text } from '../locale';
import { Notice } from './Notice';

export type Editor = 'provider' | 'add' | 'address' | { remove: string };

interface Props {
  config: LoginConfig;
  editor: Editor;
  saving: boolean;
  notice: React.ReactNode;
  address?: string;
  save: (changes: Partial<SaveRequest>) => void;
  move: (address: string) => void;
  onCancel: () => void;
}

export function SettingsDialog({ config, editor, saving, notice, address = '', save, move, onCancel }: Props) {
  const formId = React.useId();
  const [draft, setDraft] = React.useState({
    issuer: config.issuer,
    clientId: config.clientId,
    secret: '',
    admin: config.admin,
    email: '',
    address,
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
          data-modal-autofocus={['issuer', 'email', 'address'].includes(name) ? '' : undefined}
          disabled={saving}
          required={name !== 'address'}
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
  let next: string | undefined;

  if (editor === 'provider') {
    title = first ? text.provider.setupTitle : text.provider.editTitle;
    action = text.common.save;
    if (issuer && clientId && admin && draft.secret.trim()) {
      changes = { issuer, clientId, admin, secret: draft.secret, emails: first ? [admin] : config.emails };
    }
    fields = (
      <>
        {field('issuer', text.provider.issuer, 'https://sso.example.com', 'url')}
        {field('clientId', text.provider.clientId, 'dsh-web')}
        {field(
          'secret',
          text.provider.secret,
          first ? text.provider.enterSecret : changed ? text.provider.reenterSecret : text.provider.newSecret,
          'password',
        )}
        {first && field('admin', text.provider.adminEmail, 'admin@example.com', 'email')}
      </>
    );
  } else if (editor === 'address') {
    title = text.address.editTitle;
    action = text.common.save;
    if (draft.address.trim() !== address) next = draft.address.trim();
    fields = (
      <>
        <p>{text.address.description}</p>
        {field('address', text.address.url, 'https://dsh.example.com', 'url')}
      </>
    );
  } else if (editor === 'add') {
    const email = draft.email.trim().toLowerCase();
    const duplicate = config.emails.includes(email);
    title = text.users.addTitle;
    action = text.users.add;
    if (email && !duplicate) changes = { emails: [...config.emails, email] };
    fields = (
      <>
        {field('email', text.users.email, 'name@example.com', 'email')}
        {duplicate && <Notice message={text.users.duplicate} />}
      </>
    );
  } else {
    title = text.users.removeTitle;
    action = text.users.remove;
    changes = { emails: config.emails.filter((item) => item !== editor.remove) };
    fields = text.users.revoke(editor.remove);
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (next !== undefined) move(next);
    else if (changes) save(changes);
  }

  return (
    <Modal
      open
      title={title}
      closeLabel={text.common.close}
      onClose={() => {
        if (!saving) onCancel();
      }}
      backdropBlur={false}
      className="dsh-sso-login-dialog"
      contentClassName="dsh-sso-login-content"
      footer={
        <>
          <Button
            variant="outline"
            data-modal-autofocus={removing ? '' : undefined}
            disabled={saving}
            onClick={onCancel}
          >
            {text.common.cancel}
          </Button>
          <Button
            form={formId}
            type="submit"
            variant="primary"
            className={removing ? 'dsh-sso-login-danger' : undefined}
            disabled={saving || (!changes && next === undefined)}
          >
            {action}
          </Button>
        </>
      }
    >
      <form id={formId} className="dsh-sso-login-form" onSubmit={submit}>
        {fields}
        {notice}
      </form>
    </Modal>
  );
}
