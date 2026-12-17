import * as React from 'react';
import { Button, IconWarningOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client';

interface Props {
  message: string;
  /** Page-level failures use the host alert block; dialog fields keep the inline row. */
  block?: boolean;
  action?: { label: string; disabled: boolean; onClick: () => void };
}

export function Notice({ message, block, action }: Props) {
  return (
    <div className={block ? 'dsh-sso-login-alert' : 'dsh-sso-login-error'}>
      <IconWarningOutlineRegular size={block ? 16 : 14} />
      <p role="alert">{message}</p>
      {action && (
        <Button size="sm" variant="outline" disabled={action.disabled} onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}
