export const name = 'dsh-sso-login';
export const emailLimit = 100;
export const settingsPath = '/api/dsh-sso-login/settings';

export interface LoginConfig {
  issuer: string;
  clientId: string;
  admin: string;
  emails: string[];
  enabled: boolean;
  disableToken: boolean;
}

export type Access =
  | { config: LoginConfig & { revision: string; callback: string }; canDisableToken: boolean }
  | { notice: 'adminOnly' | 'external' };

export type SaveError =
  | 'invalid'
  | 'secret'
  | 'conflict'
  | 'write'
  | 'provider'
  | 'forbidden'
  | 'network'
  | 'loginRequired'
  | 'https';

export type SaveRequest = LoginConfig & { revision: string; secret: string };
