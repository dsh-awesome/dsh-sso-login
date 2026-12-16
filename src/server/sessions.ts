import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

import { name } from '../shared';
import type { Host, Peer } from './context';

export const sessionSeconds = 8 * 60 * 60;
export const sessionCookie = '__Host-dsh_sso_login';

export function setCookie(key: string, value: string, seconds: number) {
  const sameSite = key === sessionCookie ? 'Strict' : 'Lax';
  return key + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=' + sameSite + '; Max-Age=' + seconds;
}

export function cookie(headers: Headers | IncomingHttpHeaders, name: string) {
  const raw = headers instanceof Headers ? headers.get('cookie') : headers.cookie;
  const values = raw?.split(/;\s*/).filter((pair) => pair.startsWith(name + '='));
  return values?.length === 1 ? values[0].slice(name.length + 1) : '';
}

export interface Session {
  email: string;
  peer: Peer;
  expires: number;
  timer: NodeJS.Timeout;
  streams: Set<Duplex | ServerResponse>;
}

export function createSessions(ctx: Host, host: string) {
  const sessions = new Map<string, Session>();

  async function revoke(id: string) {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    clearTimeout(session.timer);
    for (const stream of session.streams) stream.destroy();
    try {
      await session.peer.dispose();
    } catch {
      ctx.logger?.warn(name + ': failed to release a DSH peer');
    }
  }

  function issue(email: string) {
    if (sessions.size >= 256) throw new Error('Session limit reached');
    const id = randomBytes(32).toString('base64url');
    const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } });
    const loginAt = Date.now();
    const release = () => void revoke(id);
    const timer = setTimeout(release, sessionSeconds * 1000).unref();
    sessions.set(id, { email, peer, expires: loginAt + sessionSeconds * 1000, timer, streams: new Set() });
    peer.signal.addEventListener('abort', release, { once: true });
    try {
      ctx.get('deviceHub')?.bindLogin(peer, {
        id: randomUUID(),
        kind: 'browser',
        secure: ctx.webServer.protocol === 'https:',
        loginAt,
      });
    } catch (err) {
      release();
      throw err;
    }
    return id;
  }

  function lookup(headers: Headers | IncomingHttpHeaders) {
    const authority = headers instanceof Headers ? headers.get('host') : headers.host;
    if (authority !== host) return;
    const session = sessions.get(cookie(headers, sessionCookie));
    if (session && session.expires > Date.now() && !session.peer.signal.aborted) return session;
  }

  async function restrict(emails: Set<string>, disconnectOthers: boolean, keep?: Session) {
    const closing = [];
    for (const [id, session] of sessions) {
      if (!emails.has(session.email) || (disconnectOthers && session !== keep)) closing.push(revoke(id));
    }
    await Promise.all(closing);
  }

  // DSH invokes the same synchronous provider for authenticated HTTP and upgrade routes.
  ctx.connection.authentication.register({ authenticate: ({ headers }) => lookup(headers)?.peer });

  return { lookup, issue, revoke, restrict, dispose: () => Promise.all([...sessions.keys()].map(revoke)) };
}

export function track(session: Session, stream: Duplex | ServerResponse) {
  session.streams.add(stream);
  stream.once('close', () => session.streams.delete(stream));
}
