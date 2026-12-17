import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import { emailLimit, type LoginConfig } from '../shared';

export type Settings = Omit<LoginConfig, 'emails'> & { secret: string; emails: Set<string> };

export function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !/[?#\\\s]/.test(value);
}

function allowedEmails(list: unknown) {
  if (!Array.isArray(list) || list.some((email) => typeof email !== 'string')) {
    throw new Error('dsh-sso-login: emails must be a list of addresses');
  }
  const addresses = new Set(list.map((email: string) => email.toLowerCase()));
  if (addresses.size < 1 || addresses.size > emailLimit) {
    throw new Error('dsh-sso-login: expected 1 to ' + emailLimit + ' emails');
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
      domain.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    ) {
      throw new Error('dsh-sso-login: invalid address in emails');
    }
  }
  return addresses;
}

// Checks settings.json and settings requests alike, so every field arrives untyped.
export function validate(
  { issuer, clientId, secret, emails, admin, enabled, disableToken }: Record<string, unknown>,
  https: boolean,
): Settings {
  if (typeof enabled !== 'boolean' || typeof disableToken !== 'boolean' || (!enabled && disableToken))
    throw new Error('dsh-sso-login: at least one login method is required');
  if (enabled && !https) throw new Error('dsh-sso-login: SSO requires an HTTPS --public-url');
  if (!isHttpsUrl(issuer)) throw new Error('dsh-sso-login: invalid HTTPS issuer');
  if (typeof clientId !== 'string' || !/^[a-zA-Z0-9._:@/+~-]{1,512}$/.test(clientId))
    throw new Error('dsh-sso-login: invalid clientId');
  if (typeof secret !== 'string' || !secret.trim() || secret.length > 8192 || /[\r\n\x00]/.test(secret))
    throw new Error('dsh-sso-login: invalid secret');
  const addresses = allowedEmails(emails);
  const owner = typeof admin === 'string' ? admin.toLowerCase() : '';
  if (!addresses.has(owner)) throw new Error('dsh-sso-login: admin must be one of the emails');
  return { issuer, clientId, secret, emails: addresses, admin: owner, enabled, disableToken };
}

export async function loadSettings(profileDir: string, https: boolean) {
  const dir = process.env.DSH_SSO_DIR ?? join(profileDir, 'dsh-sso-login');
  if (!isAbsolute(dir)) throw new Error('dsh-sso-login: DSH_SSO_DIR must be an absolute path');
  const file = join(dir, 'settings.json');

  async function save({ issuer, clientId, secret, admin, enabled, disableToken, emails }: Settings) {
    const json = JSON.stringify(
      { issuer, clientId, secret, admin, enabled, disableToken, emails: [...emails] },
      null,
      2,
    );
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // Write and rename, so the secret never sits in a partial or wider-readable file.
    const tmp = file + '.' + randomUUID();
    try {
      await writeFile(tmp, json + '\n', { mode: 0o600, flag: 'wx' });
      await rename(tmp, file);
    } catch (error) {
      await unlink(tmp).catch(() => {});
      throw error;
    }
  }

  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { save };
  }
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    // JSON.parse quotes the source text, which can include the client secret.
    throw new Error('dsh-sso-login: settings.json is not valid JSON');
  }
  return { save, initial: validate(input, https) };
}
