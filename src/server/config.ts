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

export function isClientId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9._:@/+~-]{1,512}$/.test(value);
}

export function email(value: unknown) {
  if (typeof value !== 'string') return;
  const address = value.toLowerCase();
  const [local, domain, extra] = address.split('@');
  if (
    extra !== undefined ||
    !/^[a-z0-9_+.-]{1,64}$/.test(local) ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    !domain?.includes('.') ||
    domain.length > 253 ||
    domain.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    return;
  return address;
}

function allowedEmails(list: unknown) {
  if (!Array.isArray(list)) throw new Error('dsh-sso-login: emails must be a list of addresses');
  const addresses = new Set<string>();
  for (const value of list) {
    const address = email(value);
    if (!address) throw new Error('dsh-sso-login: invalid address in emails');
    addresses.add(address);
  }
  if (!addresses.size || addresses.size > emailLimit)
    throw new Error('dsh-sso-login: expected 1 to ' + emailLimit + ' emails');
  return addresses;
}

// Checks settings.json and settings requests alike, so every field arrives untyped.
export function validate(
  { issuer, clientId, secret, emails, admin, enabled, disableToken }: Record<string, unknown>,
  https: boolean,
): Settings {
  if (typeof enabled !== 'boolean' || typeof disableToken !== 'boolean' || (!enabled && disableToken))
    throw new Error('dsh-sso-login: at least one login method is required');
  if (enabled && !https) throw new Error('dsh-sso-login: SSO requires an HTTPS public address');
  if (!isHttpsUrl(issuer)) throw new Error('dsh-sso-login: invalid HTTPS issuer');
  if (!isClientId(clientId)) throw new Error('dsh-sso-login: invalid clientId');
  if (typeof secret !== 'string' || !secret.trim() || secret.length > 8192 || /[\r\n\x00]/.test(secret))
    throw new Error('dsh-sso-login: invalid secret');
  const addresses = allowedEmails(emails);
  const owner = typeof admin === 'string' ? admin.toLowerCase() : '';
  if (!addresses.has(owner)) throw new Error('dsh-sso-login: admin must be one of the emails');
  return { issuer, clientId, secret, emails: addresses, admin: owner, enabled, disableToken };
}

// Checked where the settings load, so a bad DSH_SSO_DIR cannot keep the desktop from providing its services.
export function settingsDir(profileDir: string) {
  return process.env.DSH_SSO_DIR ?? join(profileDir, 'dsh-sso-login');
}

// Write and rename, so the secret never sits in a partial or wider-readable file.
async function writePrivate(dir: string, file: string, value: object) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomUUID();
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(tmp, file);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

/** An HTTPS root URL with nothing else in it, as `https://host/`, or undefined. */
export function publicRoot(value: unknown) {
  if (!isHttpsUrl(value)) return;
  const url = new URL(value);
  if (url.pathname === '/' && !url.search && !url.hash) return url.origin + '/';
}

// The public address saved on the desktop. A missing or unreadable file means none, because DSH's
// connection waits for the trusted hosts this file provides.
export function addressFile(dir: string) {
  const file = join(dir, 'address.json');
  return {
    async read() {
      if (!isAbsolute(dir)) return '';
      try {
        return publicRoot(JSON.parse(await readFile(file, 'utf8'))?.address) ?? '';
      } catch {
        return '';
      }
    },
    save: (address: string) => writePrivate(dir, file, { address }),
  };
}

export async function loadSettings(dir: string, https: boolean) {
  if (!isAbsolute(dir)) throw new Error('dsh-sso-login: DSH_SSO_DIR must be an absolute path');
  const file = join(dir, 'settings.json');

  async function save({ issuer, clientId, secret, admin, enabled, disableToken, emails }: Settings) {
    await writePrivate(dir, file, { issuer, clientId, secret, admin, enabled, disableToken, emails: [...emails] });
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
