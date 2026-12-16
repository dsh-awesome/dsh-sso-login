import { randomUUID } from 'node:crypto';

import { emailLimit, settingsPath, type Access, type SaveError } from '../shared';
import { validate, type Store, type Settings, type Input } from './config';
import type { Host } from './context';
import type { createFlows } from './flows';
import { callback, createProvider } from './oidc';
import type { createSessions, Session } from './sessions';

const headers = { 'Cache-Control': 'private, no-store' };
const failure = (error: SaveError, status = 400) => Response.json({ error }, { status, headers });

export function createManagement(
  ctx: Host,
  store: Store,
  sessions: ReturnType<typeof createSessions>,
  flows: ReturnType<typeof createFlows>,
) {
  const { url } = store;
  let current = store.initial;
  let provider = current?.enabled ? createProvider(current) : undefined;
  let releaseToken = current?.disableToken ? undefined : ctx.provide('dshSsoToken', {});
  let revision = randomUUID();
  let writing = false;
  let active = true;

  function access(session?: Session): Access {
    if (session && session.email !== current?.admin) {
      return { notice: current?.admin ? 'adminOnly' : 'external' };
    }
    return {
      canDisableToken: !!session,
      config: {
        revision,
        issuer: current?.issuer ?? '',
        clientId: current?.clientId ?? '',
        emails: [...(current?.emails ?? [])],
        callback: store.advertised ? url.origin + callback : '',
        admin: current?.admin ?? '',
        enabled: !!provider,
        disableToken: !!current?.disableToken,
      },
    };
  }

  // Serialize setup and edits. An issuer change must never forward the old client secret.
  async function commit(input: Input, actor?: Session): Promise<SaveError | undefined> {
    if (writing || !active) return 'conflict';
    if (input.enabled && !store.advertised) return 'https';
    if (input.disableToken && (!actor || !input.enabled || !current?.enabled)) return 'loginRequired';
    writing = true;
    try {
      let settings: Settings;
      try {
        settings = validate(url, input);
      } catch {
        return 'invalid';
      }
      const changed =
        !current ||
        current.issuer !== settings.issuer ||
        current.clientId !== settings.clientId ||
        current.secret !== settings.secret;
      const next = settings.enabled ? createProvider(settings) : undefined;
      if (next && (changed || !provider)) {
        try {
          await next.check();
        } catch {
          return 'provider';
        }
      }
      if (!active || actor?.peer.signal.aborted || (actor && actor.expires <= Date.now())) return 'forbidden';
      try {
        await store.save(settings);
      } catch {
        return 'write';
      }
      const disconnectOthers = changed || (!!current?.enabled && !settings.enabled);
      current = settings;
      provider = next;
      revision = randomUUID();
      flows.clear();
      // Keep the editing administrator connected so an incorrect client secret can be corrected.
      if (settings.disableToken && releaseToken) {
        const revoke = releaseToken;
        releaseToken = undefined;
        await revoke();
      } else if (!settings.disableToken && !releaseToken) {
        releaseToken = ctx.provide('dshSsoToken', {});
      }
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
      const token = !session && releaseToken && ctx.connection.authentication.authenticate(request).peer;
      if (!active || (!token && !session) || request.headers.get('x-dsh-sso-login') !== '1')
        return failure('forbidden', 403);
      if (request.method === 'GET') return Response.json(access(session), { headers });
      const source = store.advertised ? url.origin : ctx.webServer.protocol + '//' + request.headers.get('host');
      if (
        request.method !== 'POST' ||
        request.headers.get('origin') !== source ||
        (session && session.email !== current?.admin)
      )
        return failure('forbidden', 403);
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return failure('invalid', 415);
      const raw = await request.text();
      if (raw.length > 65536) return failure('invalid', 413);
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return failure('invalid');
      }
      if (body?.revision !== revision) return failure('conflict', 409);
      const { issuer, clientId, secret, emails, enabled, disableToken } = body;
      const admin = current?.admin ?? (typeof body.admin === 'string' ? body.admin.trim().toLowerCase() : '');
      if (
        !admin ||
        typeof secret !== 'string' ||
        !Array.isArray(emails) ||
        emails.length > emailLimit ||
        emails.some((v: unknown) => typeof v !== 'string' || !v || /[\s,，]/.test(v))
      )
        return failure('invalid');
      if (!secret && (!current || issuer !== current.issuer || clientId !== current.clientId)) return failure('secret');
      const error = await commit(
        {
          issuer,
          clientId,
          secret: secret || current?.secret || '',
          admin,
          enabled,
          disableToken,
          emails: emails.join('\n'),
        },
        session,
      );
      if (error) return failure(error, error === 'conflict' ? 409 : error === 'forbidden' ? 403 : 400);
      return Response.json(access(session), { headers });
    },
  });

  return {
    get active() {
      return active;
    },
    get provider() {
      return provider;
    },
    get tokenEnabled() {
      return !!releaseToken;
    },
    dispose() {
      active = false;
    },
  };
}
