import { randomUUID } from 'node:crypto';

import { reviewPath, type LoginAction, type Review } from '../shared';
import type { Execution, Host } from './context';
import type { Session } from './sessions';
import type { Management } from './tools';

interface Pending {
  id: string;
  command: LoginAction;
  running?: boolean;
  finish(result: object): void;
}

const reply = (data: object, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

// A model call has no browser identity. Only a separate authenticated review can authorize it.
export function registerReview(
  ctx: Host,
  tool: { name: string; description: string; inputSchema: object },
  api: Management,
  parse: (input: unknown) => LoginAction | undefined,
  run: (command: LoginAction, actor?: Session, secret?: unknown) => Promise<object>,
) {
  const pending = new Map<string, Pending>();
  ctx.inject(['tools'], (scope) => {
    scope.effect(() => () => {
      for (const item of pending.values()) item.finish({ error: 'cancelled' });
    });
    scope.tools.register({
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      host: 'independent',
      output: { schema: { type: 'string' }, render: (_args: unknown, text: string) => [{ type: 'text', text }] },
      async execute(input: unknown, { callId, signal }: Execution) {
        signal.throwIfAborted();
        const command = parse(input);
        if (!command || !callId || pending.has(callId)) return JSON.stringify({ error: 'invalid' });
        return new Promise<string>((resolve) => {
          const cancel = () => finish({ error: 'cancelled' });
          const timer = setTimeout(cancel, 120_000);
          const finish = (result: object) => {
            signal.removeEventListener('abort', cancel);
            clearTimeout(timer);
            if (pending.get(callId)?.finish === finish) pending.delete(callId);
            resolve(JSON.stringify(result));
          };
          signal.addEventListener('abort', cancel, { once: true });
          pending.set(callId, { id: randomUUID(), command, finish });
        });
      },
    });
  });

  ctx.connection.fetch.register({
    path: reviewPath,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const auth = await api.admit(request);
      if (auth instanceof Response) return auth;
      const access = api.access(auth.session);
      if (!auth.admin || !('config' in access)) return reply({ error: 'forbidden' }, 403);
      const callId = new URL(request.url).searchParams.get('callId') ?? '';
      const item = pending.get(callId);
      if (!item || item.running) return reply({ error: 'conflict' }, 409);
      const { command, id } = item;
      const { config } = access;
      const needsSecret =
        command.action === 'configure' &&
        (!config.issuer ||
          (command.issuer ?? config.issuer) !== config.issuer ||
          (command.clientId ?? config.clientId) !== config.clientId);
      if (!auth.body) {
        const detail =
          command.action === 'configure' && needsSecret
            ? { ...command, issuer: command.issuer ?? config.issuer, clientId: command.clientId ?? config.clientId }
            : command;
        return reply({ command: detail, id, revision: config.revision, needsSecret } satisfies Review);
      }
      const { accept, secret } = auth.body;
      if (auth.body.id !== id || auth.body.revision !== config.revision || typeof accept !== 'boolean')
        return reply({ error: 'conflict' }, 409);
      if (accept && needsSecret && (typeof secret !== 'string' || !secret.trim()))
        return reply({ error: 'secret' }, 400);
      item.running = true;
      try {
        const result = accept
          ? await run(command, auth.session, needsSecret ? secret : undefined)
          : { error: 'cancelled' };
        item.finish(result);
        return reply({ ok: true });
      } catch {
        item.finish({ error: 'write' });
        return reply({ error: 'write' }, 500);
      }
    },
  });
}
