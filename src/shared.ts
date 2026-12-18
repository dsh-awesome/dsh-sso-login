export const name = 'dsh-sso-login';
export const settingsPath = '/api/dsh-sso-login/settings';
export const addressPath = '/api/dsh-sso-login/address';
export const emailLimit = 100;

export interface LoginConfig {
  issuer: string;
  clientId: string;
  admin: string;
  emails: string[];
  enabled: boolean;
  disableToken: boolean;
}

/** The public address on the desktop. Without one, DSH is reached at the Web Bridge address, without single sign-on. */
export interface Address {
  saved: string;
  // The address this run serves; a different saved one applies after DSH restarts.
  active: string;
  local: string;
}

export type Access =
  | { config: LoginConfig & { revision: string; callback: string }; canDisableToken: boolean; address?: Address }
  | { notice: 'adminOnly' };

export type SaveRequest = LoginConfig & { revision: string; secret: string };

// `network` is reported by the client when the request itself fails.
export type SaveError =
  | 'invalid'
  | 'secret'
  | 'conflict'
  | 'write'
  | 'provider'
  | 'forbidden'
  | 'network'
  | 'loginRequired'
  | 'https'
  | 'address'
  | 'addressLocked';

export const reviewPath = '/api/dsh-sso-login/review';
export type LoginAction =
  | { action: 'status' | 'list_users' }
  | { action: 'add_user' | 'remove_user'; email: string }
  | { action: 'set_address'; address: string }
  | { action: 'configure'; issuer?: string; clientId?: string; admin?: string; enabled?: boolean };

export interface Review {
  command: LoginAction;
  revision: string;
  id: string;
  needsSecret: boolean;
}
