import { randomUUID } from 'node:crypto';

import { settingsPath, type Access, type SaveError } from '../shared';
import { validate, type Settings } from './config';
import type { Host } from './context';
import type { createFlows } from './flows';
import { callback, createProvider } from './oidc';
import type { createSessions, Session } from './sessions';

const noStore = { 'Cache-Control': 'private, no-store' };
const statuses: Partial<Record<SaveError, number>> = { conflict: 409, forbidden: 403, write: 500 };
const failure = (error: SaveError, status = statuses[error] ?? 400) =>
  Response.json({ error }, { status, headers: noStore });

interface Options {
  origin: string;
  advertised: boolean;
  initial?: Settings;
  save: (settings: Settings) => Promise<void>;
  sessions: ReturnType<typeof createSessions>;
  flows: ReturnType<typeof createFlows>;
}

// Registers the settings route. The returned state is shared with the login hooks in index.ts.
export function createManagement(ctx: Host, { origin, advertised, initial, save, sessions, flows }: Options) {
  let current = initial;
  let revision = randomUUID();
  let writing = false;
  const state = {
    active: true,
    provider: current?.enabled ? createProvider(current, origin + callback) : undefined,
    releaseToken: current?.disableToken ? undefined : ctx.provide('dshSsoToken', {}),
  };

  function access(session?: Session): Access {
    if (session && session.email !== current?.admin) return { notice: 'adminOnly' };
    return {
      canDisableToken: !!session,
      config: {
        revision,
        issuer: current?.issuer ?? '',
        clientId: current?.clientId ?? '',
        emails: [...(current?.emails ?? [])],
        callback: advertised ? origin + callback : '',
        admin: current?.admin ?? '',
        enabled: !!state.provider,
        disableToken: !!current?.disableToken,
      },
    };
  }

  // One change at a time: provider discovery and the file write both wait between the checks and the swap.
  async function commit(input: Record<string, unknown>, actor?: Session): Promise<SaveError | undefined> {
    if (writing || !state.active) return 'conflict';
    if (input.enabled && !advertised) return 'https';
    if (input.disableToken && (!actor || !input.enabled || !current?.enabled)) return 'loginRequired';
    writing = true;
    try {
      let settings: Settings;
      try {
        settings = validate(input, advertised);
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

  ctx.connection.fetch.register({
    path: settingsPath,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const session = sessions.lookup(request.headers);
      const token = !session && state.releaseToken && ctx.connection.authentication.authenticate(request).peer;
      if (!state.active || (!token && !session) || request.headers.get('x-dsh-sso-login') !== '1')
        return failure('forbidden');
      if (request.method === 'GET') return Response.json(access(session), { headers: noStore });
      const source = advertised ? origin : ctx.webServer.protocol + '//' + request.headers.get('host');
      if (request.headers.get('origin') !== source || (session && session.email !== current?.admin))
        return failure('forbidden');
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
      const { issuer, clientId, secret, emails, enabled, disableToken } = body;
      // A new issuer or client must come with its own secret, so the stored one is not sent elsewhere.
      if (!secret && (!current || issuer !== current.issuer || clientId !== current.clientId)) return failure('secret');
      const admin = current?.admin ?? body.admin;
      const error = await commit(
        { issuer, clientId, secret: secret || current?.secret, admin, enabled, disableToken, emails },
        session,
      );
      return error ? failure(error) : Response.json(access(session), { headers: noStore });
    },
  });

  return state;
}
