import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { parseEnv } from 'node:util';

import { emailLimit } from '../shared';
import type { Host } from './context';

function httpsUrl(value: string | undefined, label: string) {
  const url = value && URL.canParse(value) ? new URL(value) : undefined;
  if (
    typeof value !== 'string' ||
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    /[?#\\\s]/.test(value)
  ) {
    throw new Error('dsh-sso-login: invalid HTTPS ' + label);
  }
  return url;
}

function allowedEmails(text: string) {
  const addresses = new Set(
    text
      .toLowerCase()
      .split(/[\s,，]+/)
      .filter(Boolean),
  );
  if (addresses.size < 1 || addresses.size > emailLimit) {
    throw new Error('dsh-sso-login: expected 1–' + emailLimit + ' allowed emails');
  }
  for (const email of addresses) {
    const [local, domain, extra] = email.split('@');
    if (
      extra !== undefined ||
      !/^[a-z0-9_+.-]{1,64}$/.test(local) ||
      local.startsWith('.') ||
      local.endsWith('.') ||
      local.includes('..') ||
      !domain?.includes('.') ||
      domain.length > 253 ||
      domain.split('.').some((s) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))
    ) {
      throw new Error('dsh-sso-login: invalid address in allowed-emails');
    }
  }
  return addresses;
}

export interface Settings {
  url: URL;
  issuer: string;
  clientId: string;
  secret: string;
  emails: Set<string>;
  admin?: string;
  enabled: boolean;
  disableToken: boolean;
}

export type Input = Omit<Settings, 'url' | 'emails'> & { emails: string };

export function validate(
  url: URL,
  { issuer, clientId, secret, emails, admin, enabled, disableToken }: Input,
): Settings {
  if (typeof enabled !== 'boolean' || typeof disableToken !== 'boolean' || (!enabled && disableToken))
    throw new Error('dsh-sso-login: at least one login method is required');
  if (enabled && url.protocol !== 'https:') throw new Error('dsh-sso-login: SSO requires an HTTPS --public-url');
  httpsUrl(issuer, 'issuer');
  if (typeof clientId !== 'string' || !/^[a-zA-Z0-9._:@/+~-]{1,512}$/.test(clientId))
    throw new Error('dsh-sso-login: invalid client-id');
  if (typeof secret !== 'string' || !secret.trim() || secret.length > 8192 || /[\r\n\x00]/.test(secret))
    throw new Error('dsh-sso-login: invalid client-secret');
  const addresses = allowedEmails(emails);
  if (admin !== undefined && !addresses.has(admin)) throw new Error('dsh-sso-login: admin must be in allowed-emails');
  return { url, issuer, clientId, secret, emails: addresses, admin, enabled, disableToken };
}

async function atomicWrite(file: string, value: string) {
  const tmp = file + '.' + randomUUID();
  try {
    await writeFile(tmp, value, { mode: 0o600, flag: 'wx' });
    await rename(tmp, file);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

async function list(dir: string) {
  try {
    return await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  }
}

export async function loadSettings({ webServer: server, webStartup: startup, profileContext }: Host) {
  const url =
    startup.publicUrl === undefined ? new URL('http://localhost/') : httpsUrl(startup.publicUrl, '--public-url');
  if (url.pathname !== '/' || (startup.publicUrl && !startup.trustedHosts.includes(url.host))) {
    throw new Error('dsh-sso-login: use a root URL and the same authority in --trusted-host');
  }
  if (server.protocol !== 'https:' && !['127.0.0.1', '::1'].includes(server.host)) {
    throw new Error('dsh-sso-login: bind HTTP to loopback behind an HTTPS reverse proxy or enable TLS');
  }
  let dir = process.env.DSH_SSO_DIR;
  if (dir === undefined) {
    const legacy = '/etc/dsh-sso';
    dir = (await list(legacy)).length ? legacy : join(profileContext.dir, 'dsh-sso-login');
  }
  if (!isAbsolute(dir)) throw new Error('dsh-sso-login: DSH_SSO_DIR must be an absolute path');
  const files = await list(dir);
  const file = join(dir, 'settings.json');

  const store = {
    url,
    advertised: startup.publicUrl !== undefined,
    initial: undefined as Settings | undefined,

    async save({ issuer, clientId, secret, admin, enabled, disableToken, emails }: Settings) {
      const input: Input = { issuer, clientId, secret, admin, enabled, disableToken, emails: [...emails].join('\n') };
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await atomicWrite(file, JSON.stringify(input, null, 2) + '\n');
    },
  };
  if (files.includes('settings.json')) {
    const input = JSON.parse(await readFile(file, 'utf8'));
    if (!input.admin) throw new Error('dsh-sso-login: missing administrator');
    store.initial = validate(url, { enabled: true, disableToken: true, ...input });
    return store;
  }
  const legacyFiles = ['provider.env', 'client-id', 'client-secret', 'allowed-emails'];
  if (!legacyFiles.some((key) => files.includes(key))) return store;
  const read = async (key: string) => (await readFile(join(dir, key), 'utf8')).replace(/[\r\n]+$/, '');
  const [provider, clientId, secret, emails] = await Promise.all(legacyFiles.map(read));
  const issuer = parseEnv(provider).OAUTH2_PROXY_OIDC_ISSUER_URL ?? '';
  const admin = process.env.DSH_SSO_ADMIN?.trim().toLowerCase();
  store.initial = validate(url, { issuer, clientId, secret, emails, admin, enabled: true, disableToken: true });
  return store;
}

export type Store = Awaited<ReturnType<typeof loadSettings>>;
