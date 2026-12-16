import * as React from 'react';
import {
  Button,
  IconTrashOutlineRegular,
  IconUserOutlineRegular,
  Switch,
  Tag,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client';

import { emailLimit, type LoginConfig, type SaveRequest } from '../../shared';
import type { Text } from '../locale';

export type Editor = 'provider' | 'add' | { remove: string };

export interface AdminProps {
  config: LoginConfig & { callback: string };
  text: Text;
  saving: boolean;
  save: (changes: Partial<SaveRequest>) => void;
}

interface Props extends AdminProps {
  canDisableToken: boolean;
  onOpen: (editor: Editor) => void;
}

export function Administration({ config, canDisableToken, text, saving, save, onOpen }: Props) {
  const { callback, issuer, clientId, admin, emails, enabled, disableToken } = config;

  function method(key: 'enabled' | 'disableToken', hint: string, locked: boolean) {
    const label = key === 'enabled' ? text.enable : text.disableToken;
    return (
      <div className="row method">
        <div>
          {label}
          <p>{hint}</p>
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
      <section>
        <header className="row">
          <h3>{text.providerTitle}</h3>
          <Button
            size="sm"
            variant={admin ? 'outline' : 'primary'}
            disabled={saving}
            onClick={() => onOpen('provider')}
          >
            {admin ? text.edit : text.configure}
          </Button>
        </header>
        <dl className="card">
          <dt>{text.callback}</dt>
          <dd>{callback || text.errors.https}</dd>
          {admin && (
            <>
              <dt>Issuer URL</dt>
              <dd>{issuer}</dd>
              <dt>Client ID</dt>
              <dd>{clientId}</dd>
            </>
          )}
        </dl>
      </section>
      <section>
        <h3>{text.methods}</h3>
        <div className="card">
          {method('enabled', admin ? text.auto : text.setup, !admin || !callback || disableToken)}
          {method(
            'disableToken',
            disableToken ? text.ssoOnly : canDisableToken ? text.tokenHint : text.errors.loginRequired,
            !enabled || !canDisableToken,
          )}
        </div>
      </section>
      {admin && (
        <section>
          <header className="row">
            <h3>
              {text.emailsTitle}
              <small>
                {emails.length}/{emailLimit}
              </small>
            </h3>
            <Button
              size="sm"
              variant="outline"
              aria-label={text.addUser}
              disabled={saving || emails.length >= emailLimit}
              onClick={() => onOpen('add')}
            >
              {text.add}
            </Button>
          </header>
          <ul className="card" aria-label={text.emailsTitle}>
            {emails.map((email) => (
              <li key={email}>
                <IconUserOutlineRegular size={16} />
                <span>{email}</span>
                {email === admin ? (
                  <Tag tone="neutral">{text.admin}</Tag>
                ) : (
                  <Tooltip label={text.removeUser} side="left" portal>
                    <Button
                      size="sm"
                      aria-label={text.remove(email)}
                      aria-haspopup="dialog"
                      disabled={saving}
                      onClick={() => onOpen({ remove: email })}
                    >
                      <IconTrashOutlineRegular size={16} />
                    </Button>
                  </Tooltip>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
