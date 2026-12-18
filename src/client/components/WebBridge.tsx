import * as React from 'react';
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client';

import type { PluginManager } from '../context';
import { text } from '../locale';
import { Notice } from './Notice';

const packageName = '@dsh-awesome/dsh-web-bridge';
type Status = 'missing' | 'disabled' | 'restart' | 'unavailable' | 'failed';

export function WebBridge({ manager, reload }: { manager: PluginManager; reload: () => void }) {
  const [status, setStatus] = React.useState<Status>();
  const [busy, setBusy] = React.useState(false);
  const pending = React.useRef(false);
  const lifetime = React.useRef<AbortController>(undefined);

  React.useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    async function check() {
      try {
        const result = await manager.listBundles({ names: [packageName] });
        if (controller.signal.aborted) return;
        if (!result.ok) return setStatus('unavailable');
        const bridge = result.value.find((bundle) => bundle.name === packageName);
        if (bridge?.error || bridge?.readOnlyReason) return setStatus('unavailable');
        if (!bridge?.installed) return setStatus('missing');
        setStatus(bridge.enabled ? 'restart' : 'disabled');
      } catch {
        if (!controller.signal.aborted) setStatus('unavailable');
      }
    }
    void check();
    return () => controller.abort();
  }, [manager]);

  async function activate() {
    if (pending.current || (status !== 'missing' && status !== 'disabled')) return;
    const page = lifetime.current!.signal;
    pending.current = true;
    setBusy(true);
    try {
      const result =
        status === 'missing'
          ? await manager.installBundle(packageName, { enabled: true })
          : await manager.setBundleEnabled(packageName, true);
      if (page.aborted) return;
      if (result.ok && result.value.application === 'applied') return reload();
      setStatus(result.ok && result.value.application === 'restart-required' ? 'restart' : 'failed');
    } catch {
      if (!page.aborted) setStatus('failed');
    } finally {
      pending.current = false;
      if (!page.aborted) setBusy(false);
    }
  }

  if (!status) {
    return (
      <div className="dsh-sso-login-loading" role="status" aria-label={text.common.loading}>
        <StateDot state="ongoing" />
      </div>
    );
  }
  if (status === 'unavailable' || status === 'failed') {
    return (
      <Notice
        block
        message={text.bridge[status]}
        action={{ label: text.common.reload, disabled: false, onClick: reload }}
      />
    );
  }
  const action = status === 'missing' ? text.bridge.install : text.bridge.enable;
  const progress = status === 'missing' ? text.bridge.installing : text.bridge.enabling;
  return (
    <div className="card">
      <div className="row method">
        <div role="status">
          {text.bridge.title}
          <p>{text.bridge[status]}</p>
        </div>
        {status !== 'restart' && (
          <Button
            size="sm"
            variant="outline"
            aria-label={status === 'missing' ? text.bridge.installTitle : text.bridge.enableTitle}
            disabled={busy}
            onClick={() => void activate()}
          >
            {busy ? progress : action}
          </Button>
        )}
      </div>
    </div>
  );
}
