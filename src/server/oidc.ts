import * as oidc from 'openid-client';
import type { Settings } from './config';

// Registered with the users' identity providers, so these paths cannot be renamed.
export const start = '/oauth2/start';
export const callback = '/oauth2/callback';
export const logout = '/oauth2/sign_out';

async function discover({ issuer, clientId, secret }: Settings) {
  const basic = oidc.ClientSecretBasic(secret);
  const post = oidc.ClientSecretPost(secret);
  const config = await oidc.discovery(
    new URL(issuer),
    clientId,
    undefined,
    (server, client, body, headers) => {
      const methods = server.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
      if (methods.includes('client_secret_basic')) return basic(server, client, body, headers);
      if (methods.includes('client_secret_post')) return post(server, client, body, headers);
      throw new Error('Unsupported OIDC client authentication');
    },
    { timeout: 10, execute: [oidc.enableNonRepudiationChecks] },
  );
  // openid-client checks the issuer and HTTPS endpoints itself, but accepts providers without S256 PKCE.
  const meta = config.serverMetadata();
  if (meta.code_challenge_methods_supported && !meta.supportsPKCE()) throw new Error('Provider lacks S256 PKCE');
  return config;
}

export interface Flow {
  expectedState: string;
  expectedNonce: string;
  pkceCodeVerifier: string;
}

export function createProvider(settings: Settings, redirectUri: string) {
  let provider: Promise<oidc.Configuration> | undefined;
  function getProvider() {
    return (provider ??= discover(settings).catch((error) => {
      provider = undefined;
      throw error;
    }));
  }

  async function start() {
    const config = await getProvider();
    const expectedState = oidc.randomState();
    const expectedNonce = oidc.randomNonce();
    const pkceCodeVerifier = oidc.randomPKCECodeVerifier();
    const location = oidc.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid profile email',
      state: expectedState,
      nonce: expectedNonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(pkceCodeVerifier),
      code_challenge_method: 'S256',
    });
    return { flow: { expectedState, expectedNonce, pkceCodeVerifier }, location: location.href };
  }

  async function verify(flow: Flow, url: URL) {
    const config = await getProvider();
    const tokens = await oidc.authorizationCodeGrant(config, url, {
      expectedNonce: flow.expectedNonce,
      expectedState: flow.expectedState,
      pkceCodeVerifier: flow.pkceCodeVerifier,
      idTokenExpected: true,
    });
    // idTokenExpected makes the grant fail without a validated ID token.
    const claims = tokens.claims()!;
    if (claims.email_verified !== undefined && claims.email_verified !== true) return false;
    let identity: oidc.IDToken | oidc.UserInfoResponse = claims;
    if ((!claims.email || claims.email_verified === undefined) && config.serverMetadata().userinfo_endpoint) {
      const info = await oidc.fetchUserInfo(config, tokens.access_token, claims.sub);
      if (claims.email && claims.email !== info.email) return false;
      identity = info;
    }
    return identity.email_verified === true &&
      typeof identity.email === 'string' &&
      settings.emails.has(identity.email.toLowerCase())
      ? { email: identity.email.toLowerCase() }
      : false;
  }

  return { start, verify, check: getProvider };
}

export function loginError(error: unknown) {
  if (error instanceof oidc.AuthorizationResponseError && error.error === 'access_denied') return 'cancelled';
  if (
    error instanceof TypeError ||
    (error instanceof oidc.ResponseBodyError && (error.status >= 500 || error.error === 'invalid_client')) ||
    (error instanceof oidc.ClientError &&
      (error.code === 'OAUTH_TIMEOUT' ||
        error.cause instanceof TypeError ||
        (error.cause instanceof Response && error.cause.status >= 500)))
  )
    return 'unavailable';
  return 'invalid';
}
