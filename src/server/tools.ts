import type { Access, LoginAction, SaveError } from '../shared';
import { email, isClientId, isHttpsUrl, publicRoot } from './config';
import type { Host } from './context';
import { mcp } from './mcp';
import type { Session } from './sessions';
import { registerReview } from './review';

const tool = {
  name: 'sso_login',
  description:
    'Manage DSH single sign-on and allowed emails. First setup requires issuer, clientId and admin. Enter the secret in DSH only, never in chat. Admin review required in DSH.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: { type: 'string', enum: ['status', 'list_users', 'add_user', 'remove_user', 'configure', 'set_address'] },
      email: { type: 'string', description: 'add_user or remove_user only.' },
      address: { type: 'string', description: 'Desktop HTTPS root or empty to reset. Restart required.' },
      issuer: { type: 'string', description: 'OpenID Connect HTTPS issuer.' },
      clientId: { type: 'string' },
      admin: { type: 'string', description: 'Initial administrator email only.' },
      enabled: { type: 'boolean', description: 'Enable or disable SSO. Cannot disable the only sign-in method.' },
    },
  },
};

function parse(input: unknown): LoginAction | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const { action, ...args } = input as Record<string, unknown>;
  const keys = Object.keys(args);
  if ((action === 'status' || action === 'list_users') && !keys.length) return { action };
  if ((action === 'add_user' || action === 'remove_user') && keys.length === 1) {
    const address = email(args.email);
    if (address) return { action, email: address };
  }
  if (action === 'set_address' && keys.length === 1) {
    const address = args.address === '' ? '' : publicRoot(args.address);
    if (address !== undefined) return { action, address };
  }
  if (
    action !== 'configure' ||
    !keys.length ||
    keys.some((key) => !['issuer', 'clientId', 'admin', 'enabled'].includes(key))
  )
    return;
  const { issuer, clientId, admin, enabled } = args;
  if (issuer !== undefined && (!isHttpsUrl(issuer) || issuer.length > 2048 || /\p{C}/u.test(issuer))) return;
  if (clientId !== undefined && !isClientId(clientId)) return;
  const owner = email(admin);
  if (admin !== undefined && !owner) return;
  if (enabled !== undefined && typeof enabled !== 'boolean') return;
  return { action, issuer, clientId, admin: owner, enabled };
}

export interface Management {
  authorize(request: Request): Response | { session?: Session; source: string; admin: boolean };
  admit(request: Request): Promise<Response | { session?: Session; admin: boolean; body?: Record<string, unknown> }>;
  access(session?: Session): Access;
  move(address: unknown, actor?: Session): Promise<SaveError | undefined>;
  update(input: Record<string, unknown>, actor?: Session): Promise<SaveError | undefined>;
}

export function registerLogin(ctx: Host, api: Management) {
  async function run(command: LoginAction, actor?: Session, secret?: unknown) {
    const access = api.access(actor);
    if (!('config' in access)) return { error: 'forbidden' };
    const { config, address } = access;
    const { issuer, clientId, admin, enabled, emails, callback, disableToken } = config;
    let error: SaveError | undefined;
    switch (command.action) {
      case 'status':
        return { configured: !!issuer, issuer, clientId, enabled, callback, address };
      case 'list_users':
        return { admin, emails };
      case 'set_address':
        if (!address) return { error: 'desktopOnly' };
        error = await api.move(command.address, actor);
        break;
      case 'configure': {
        if (admin && command.admin && admin !== command.admin) return { error: 'adminLocked' };
        if (!admin && (!command.admin || !command.issuer || !command.clientId)) return { error: 'setupRequired' };
        if (command.enabled === false && disableToken) return { error: 'loginRequired' };
        error = await api.update(
          {
            issuer: command.issuer ?? issuer,
            clientId: command.clientId ?? clientId,
            enabled: command.enabled ?? enabled,
            admin: admin || command.admin,
            emails: admin ? emails : [command.admin],
            secret,
          },
          actor,
        );
        break;
      }
      case 'add_user':
      case 'remove_user': {
        if (!admin) return { error: 'setupRequired' };
        const { email } = command;
        if (email === admin) return { error: 'adminLocked' };
        const add = command.action === 'add_user';
        if (emails.includes(email) === add) return { error: add ? 'duplicate' : 'notFound' };
        error = await api.update(
          { ...config, emails: add ? [...emails, email] : emails.filter((e) => e !== email) },
          actor,
        );
        break;
      }
    }
    return error ? { error } : { ok: true, action: command.action, restartRequired: command.action === 'set_address' };
  }

  ctx.connection.fetch.register({
    path: '/api/dsh-sso-login/mcp',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const auth = api.authorize(request);
      if (auth instanceof Response || !auth.admin) return new Response(null, { status: 403 });
      return mcp(request, tool, auth.source, async (args) => {
        const command = parse(args);
        if (!command) return { error: 'invalid' };
        const current = api.authorize(request);
        if (current instanceof Response || !current.admin || current.session !== auth.session)
          return { error: 'forbidden' };
        const result = await run(command, auth.session);
        if ('error' in result && result.error === 'secret')
          return { error: 'Please configure the provider in DSH Settings. Do not send secrets in chat.' };
        return result;
      });
    },
  });

  registerReview(ctx, tool, api, parse, run);
}
