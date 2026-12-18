import * as React from 'react';
import {
  Button,
  IconCheckOutlineRegular,
  IconCopyOutlineRegular,
  IconTrashOutlineRegular,
  IconUserOutlineRegular,
  Switch,
  Tag,
  Tooltip,
  useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives/client';

import { emailLimit, type Address, type LoginConfig, type SaveRequest } from '../../shared';
import { text } from '../locale';
import type { Editor } from './SettingsDialog';

interface Props {
  config: LoginConfig & { callback: string };
  canDisableToken: boolean;
  address?: Address;
  saving: boolean;
  save: (changes: Partial<SaveRequest>) => void;
  onOpen: (editor: Editor) => void;
}

function iconButton(label: string, icon: React.ReactNode, props: React.ComponentPropsWithRef<'button'>) {
  return (
    <Tooltip label={label} side="top" delayMs={300} portal>
      <Button variant="ghost" size="sm" className="dsh-sso-login-icon" aria-label={label} {...props}>
        {icon}
      </Button>
    </Tooltip>
  );
}

export function Administration({ config, canDisableToken, address, saving, save, onOpen }: Props) {
  const { callback, issuer, clientId, admin, emails, enabled, disableToken } = config;
  const { copied, onCopy } = useClipboardCopy(callback);
  const missing = address ? text.address.missing : text.errors.https;
  const shown = address && (address.saved || address.local);
  const hint =
    address && !enabled && (shown !== address.active ? text.address.restart : !address.saved && text.address.local);

  function method(key: 'enabled' | 'disableToken', locked: boolean, hint?: string) {
    const label = key === 'enabled' ? text.methods.enable : text.methods.disableToken;
    return (
      <div className="row method">
        <div>
          {label}
          {hint && <p>{hint}</p>}
        </div>
        <Switch
          label={label}
          checked={config[key]}
          disabled={saving || locked}
          onChange={(value) => save({ [key]: value })}
        />
      </div>
    );
  }

  return (
    <>
      {address && (
        <section>
          <header className="row">
            <h3>{text.address.title}</h3>
            {/* Some browsers send no pointer events to a disabled button, so the tooltip anchors on a wrapper. */}
            <Tooltip label={text.address.locked} side="top" delayMs={300} portal disabled={!enabled}>
              <span className="dsh-sso-login-tip">
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={text.address.editTitle}
                  aria-description={enabled ? text.address.locked : undefined}
                  disabled={saving || enabled}
                  onClick={() => onOpen('address')}
                >
                  {text.common.edit}
                </Button>
              </span>
            </Tooltip>
          </header>
          <dl className="card">
            <dt>{text.address.url}</dt>
            <dd>{shown}</dd>
          </dl>
          {hint && <p>{hint}</p>}
        </section>
      )}
      <section>
        <header className="row">
          <h3>{text.provider.title}</h3>
          <Button
            size="sm"
            variant={admin ? 'outline' : 'primary'}
            disabled={saving}
            onClick={() => onOpen('provider')}
          >
            {admin ? text.common.edit : text.provider.configure}
          </Button>
        </header>
        <dl className="card">
          <dt>{text.provider.callback}</dt>
          {callback ? (
            <dd className="copy">
              <span>{callback}</span>
              {iconButton(
                copied ? text.common.copied : text.provider.copy,
                copied ? <IconCheckOutlineRegular size={13} /> : <IconCopyOutlineRegular size={13} />,
                { onClick: onCopy },
              )}
            </dd>
          ) : (
            <dd className="missing">{missing}</dd>
          )}
          {admin && (
            <>
              <dt>{text.provider.issuer}</dt>
              <dd>{issuer}</dd>
              <dt>{text.provider.clientId}</dt>
              <dd>{clientId}</dd>
            </>
          )}
        </dl>
      </section>
      <section>
        <h3>{text.methods.title}</h3>
        <div className="card">
          {method(
            'enabled',
            !admin || !callback || disableToken,
            !admin ? text.methods.setup : callback ? undefined : missing,
          )}
          {!address &&
            method(
              'disableToken',
              !enabled || !canDisableToken,
              !enabled || disableToken
                ? undefined
                : canDisableToken
                  ? text.methods.disconnect
                  : text.errors.loginRequired,
            )}
        </div>
      </section>
      {admin && (
        <section>
          <header className="row">
            <h3>
              {text.users.title}
              <small>
                {emails.length}/{emailLimit}
              </small>
            </h3>
            <Button
              size="sm"
              variant="outline"
              aria-label={text.users.addTitle}
              disabled={saving || emails.length >= emailLimit}
              onClick={() => onOpen('add')}
            >
              {text.users.add}
            </Button>
          </header>
          <ul className="card" aria-label={text.users.title}>
            {emails.map((email) => (
              <li key={email}>
                <IconUserOutlineRegular size={14} />
                <span>{email}</span>
                {email === admin ? (
                  <Tag tone="neutral">{text.users.admin}</Tag>
                ) : (
                  iconButton(text.users.remove, <IconTrashOutlineRegular size={13} />, {
                    'aria-label': text.users.removeLabel(email),
                    'aria-haspopup': 'dialog',
                    className: 'dsh-sso-login-icon remove',
                    disabled: saving,
                    onClick: () => onOpen({ remove: email }),
                  })
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
