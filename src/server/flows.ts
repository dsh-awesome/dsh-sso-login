import { randomBytes } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

import type { Flow } from './oidc';
import { cookie, setCookie } from './sessions';

const prefix = '__Host-dsh_sso_flow_';
const lifetime = 300;
const statePattern = /^[A-Za-z0-9_-]{43}$/;

interface Attempt extends Flow {
  key: string;
  expires: number;
  used: boolean;
  signedIn: boolean;
}

export function createFlows() {
  const pending = new Map<string, Attempt>();

  // State selects the transaction. Only the independent HttpOnly secret binds it to a browser.
  function lookup(headers: IncomingHttpHeaders, state: string) {
    const flow = pending.get(state);
    if (flow && flow.key === cookie(headers, prefix + state)) return flow;
  }

  function browserFlows(headers: IncomingHttpHeaders) {
    const flows = new Set<Attempt>();
    for (const pair of headers.cookie?.split(/;\s*/) ?? []) {
      if (!pair.startsWith(prefix)) continue;
      const state = pair.slice(prefix.length).split('=')[0];
      const flow = lookup(headers, state);
      if (flow) flows.add(flow);
    }
    return flows;
  }

  function begin(headers: IncomingHttpHeaders, flow: Flow) {
    const now = Date.now();
    for (const [state, attempt] of pending) {
      if (attempt.expires <= now) pending.delete(state);
    }
    if (pending.size >= 1024 || browserFlows(headers).size >= 8) return;
    const key = randomBytes(32).toString('base64url');
    pending.set(flow.expectedState, { ...flow, key, expires: now + lifetime * 1000, used: false, signedIn: false });
    return setCookie(prefix + flow.expectedState, key, lifetime);
  }

  function claim(headers: IncomingHttpHeaders, url: URL) {
    const states = url.searchParams.getAll('state');
    if (states.length !== 1 || !statePattern.test(states[0])) return;
    const flow = lookup(headers, states[0]);
    if (!flow || flow.used || flow.expires <= Date.now()) return;
    // Keep the attempt cancellable by sign-out while the provider is responding.
    flow.used = true;
    return {
      flow,
      clearCookie: setCookie(prefix + flow.expectedState, '', 0),
      consume: () => pending.delete(flow.expectedState) && flow.expires > Date.now(),
      // A Strict session cookie may be absent on a second cross-site callback.
      // Other verified tabs can navigate home without creating another owner peer.
      signedIn: () => {
        for (const other of browserFlows(headers)) other.signedIn = true;
      },
    };
  }

  function cancel(headers: IncomingHttpHeaders) {
    return [...browserFlows(headers)].map(({ expectedState }) => {
      pending.delete(expectedState);
      return setCookie(prefix + expectedState, '', 0);
    });
  }

  return { begin, claim, cancel, clear: () => pending.clear() };
}
