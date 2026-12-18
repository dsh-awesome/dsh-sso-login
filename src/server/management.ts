import { randomUUID } from 'node:crypto';

import { addressPath, settingsPath, type Access, type SaveError } from '../shared';
import { publicRoot, validate, type Settings } from './config';
import type { Host } from './context';
import type { createFlows } from './flows';
import { registerLogin } from './tools';
import { callback, createProvider } from './oidc';
import type { createSessions, Session } from './sessions';

const noStore = { 'Cache-Control': 'private, no-store' };
const statuses: Partial<Record<SaveError, number>> = { conflict: 409, forbidden: 403, write: 500 };
const failure = (error: SaveError, status = statuses[error] ?? 400) =>
  Response.json({ error }, { status, headers: noStore });

export interface Desktop {
  saved: string;
  save: (address: string) => Promise<void>;
}

interface Options {
  origin: string;
  host: string;
  advertised: boolean;
  initial?: Settings;
  save: (settings: Settings) => Promise<void>;
  sessions: ReturnType<typeof createSessions>;
  flows: ReturnType<typeof createFlows>;
  desktop?: Desktop;
}

// Registers the settings route. The returned state is shared with the login hooks in index.ts.
export function createManagement(
  ctx: Host,
  { origin, host, advertised, initial, save, sessions, flows, desktop }: Options,
) {
  const { host: bind, port, protocol } = ctx.webServer;
  const local = protocol + '//' + (bind.includes(':') ? '[' + bind + ']' : bind) + ':' + port + '/';
  const active = advertised ? origin + '/' : local;
  // Single sign-on starts only on the address this run serves, and on the desktop only while no other is saved.
  const https = advertised && (!desktop || desktop.saved === active);
  let current = initial;
  let revision = randomUUID();
  let writing = false;
  const state = {
    active: true,
    provider: current?.enabled ? createProvider(current, origin + callback) : undefined,
    // The desktop provides dshSsoToken once at startup and never turns it off; DSH refuses a second provider.
    releaseToken: desktop ? async () => {} : current?.disableToken ? undefined : ctx.provide('dshSsoToken', {}),
  };

  function access(session?: Session): Access {
    if (session && session.email !== current?.admin) return { notice: 'adminOnly' };
    return {
      // The desktop always keeps DSH's token sign-in.
      canDisableToken: !desktop && !!session,
      address: desktop && { saved: desktop.saved, active, local },
      config: {
        revision,
        issuer: current?.issuer ?? '',
        clientId: current?.clientId ?? '',
        emails: [...(current?.emails ?? [])],
        callback: https ? origin + callback : '',
        admin: current?.admin ?? '',
        enabled: !!state.provider,
        disableToken: !!current?.disableToken,
      },
    };
  }

  // One change at a time: provider discovery and the file write both wait between the checks and the swap.
  async function commit(input: Record<string, unknown>, actor?: Session): Promise<SaveError | undefined> {
    if (writing || !state.active) return 'conflict';
    // Never send a previously stored secret to a different provider or client.
    const { issuer, clientId, secret } = input;
    if (!secret && (!current || issuer !== current.issuer || clientId !== current.clientId)) return 'secret';
    if (input.enabled && !current?.enabled && !https) return 'https';
    if (input.disableToken && (desktop || !actor || !input.enabled || !current?.enabled)) return 'loginRequired';
    writing = true;
    try {
      let settings: Settings;
      try {
        settings = validate(
          { ...input, secret: secret || current?.secret, admin: current?.admin ?? input.admin },
          advertised,
        );
      } catch {
        return 'invalid';
      }
      const changed =
        !current ||
        current.issuer !== settings.issuer ||
        current.clientId !== settings.clientId ||
        current.secret !== settings.secret;
      const next = settings.enabled ? createProvider(settings, origin + callback) : undefined;
      if (next && (changed || !state.provider)) {
        try {
          await next.check();
        } catch {
          return 'provider';
        }
      }
      if (!state.active || actor?.peer.signal.aborted || (actor && actor.expires <= Date.now())) return 'forbidden';
      try {
        await save(settings);
      } catch {
        return 'write';
      }
      const disconnectOthers = changed || (!!current?.enabled && !settings.enabled);
      current = settings;
      state.provider = next;
      revision = randomUUID();
      flows.clear();
      if (settings.disableToken && state.releaseToken) {
        const release = state.releaseToken;
        state.releaseToken = undefined;
        await release();
      } else if (!settings.disableToken && !state.releaseToken) {
        state.releaseToken = ctx.provide('dshSsoToken', {});
      }
      // Keep the editing administrator connected so an incorrect client secret can be corrected.
      await sessions.restrict(settings.emails, disconnectOthers, actor);
    } finally {
      writing = false;
    }
  }

  // Saved for the next start: DSH's trusted hosts and the identity provider's callback both follow it.
  async function move(input: unknown, actor?: Session): Promise<SaveError | undefined> {
    if (!desktop || writing || !state.active) return 'conflict';
    if (current?.enabled) return 'addressLocked';
    const next = input === '' ? '' : publicRoot(input);
    if (next === undefined) return 'address';
    writing = true;
    try {
      if (!state.active || actor?.peer.signal.aborted || (actor && actor.expires <= Date.now())) return 'forbidden';
      try {
        await desktop.save(next);
      } catch {
        return 'write';
      }
      desktop.saved = next;
      revision = randomUUID();
    } finally {
      writing = false;
    }
  }

  // A signed-in administrator, or DSH's own sign-in while token sign-in is on.
  function authorize(request: Request) {
    const session = sessions.lookup(request.headers);
    const token = !session && state.releaseToken && ctx.connection.authentication.authenticate(request).peer;
    if (!state.active || (!token && !session) || request.headers.get('x-dsh-sso-login') !== '1')
      return failure('forbidden');

    const authority = request.headers.get('host');
    const source = advertised && authority === host ? origin : protocol + '//' + authority;
    return { session, source, admin: !session || session.email === current?.admin };
  }

  async function admit(request: Request) {
    const auth = authorize(request);
    if (auth instanceof Response) return auth;
    const { session, source, admin } = auth;
    if (request.method === 'GET') return { session, admin };
    if (request.headers.get('origin') !== source || !admin) return failure('forbidden');
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return failure('invalid', 415);
    const raw = await request.text();
    if (raw.length > 65536) return failure('invalid', 413);
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return failure('invalid');
    }
    if (body?.revision !== revision) return failure('conflict');
    return { session, admin, body: body as Record<string, unknown> };
  }

  ctx.connection.fetch.register({
    path: settingsPath,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const admitted = await admit(request);
      if (admitted instanceof Response) return admitted;
      const { session, body } = admitted;
      if (!body) return Response.json(access(session), { headers: noStore });
      const error = await commit(body, session);
      return error ? failure(error) : Response.json(access(session), { headers: noStore });
    },
  });

  if (desktop) {
    ctx.connection.fetch.register({
      path: addressPath,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const admitted = await admit(request);
        if (admitted instanceof Response) return admitted;
        const error = await move(admitted.body?.address, admitted.session);
        return error ? failure(error) : Response.json(access(admitted.session), { headers: noStore });
      },
    });
  }

  registerLogin(ctx, {
    authorize,
    admit,
    access,
    move,
    update: (input, actor) => commit({ ...input, disableToken: current?.disableToken ?? false }, actor),
  });
  return state;
}
