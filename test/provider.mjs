// Offline OpenID provider shared by every test entry. The authorization code carries the scenario,
// the nonce and the PKCE challenge, so the token endpoint needs no state of its own.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const issuer = process.env.DSH_TEST_ISSUER ?? 'https://id.example.org';
export const host = process.env.DSH_TEST_HOST ?? 'dsh.example.org';
export const origin = 'https://' + host;

export const sample = {
  issuer,
  clientId: 'sample-client',
  secret: 'sample-secret',
  admin: 'user@example.org',
  enabled: true,
  disableToken: true,
  emails: ['user@example.org', 'other+test@example.net'],
};

export function settings(dir, changes = {}) {
  return writeFile(join(dir, 'settings.json'), JSON.stringify({ ...sample, ...changes }), { mode: 0o600 });
}

// Turns the authorization redirect into the callback the provider would send back.
export function callbackPath(location, scenario = 'success') {
  const params = new URL(location).searchParams;
  assert.equal(params.get('redirect_uri'), origin + '/oauth2/callback');
  assert.equal(params.get('response_type'), 'code');
  assert.equal(params.get('scope'), 'openid profile email');
  assert.equal(params.get('code_challenge_method'), 'S256');
  const code = [scenario, params.get('nonce'), params.get('code_challenge')].join('.');
  return '/oauth2/callback?' + new URLSearchParams({ code, state: params.get('state') });
}

const claimsFor = {
  other: { email: 'other+test@example.net' },
  guest: { email: 'guest@example.net' },
  denied: { email: 'denied@example.org' },
  unverified: { email_verified: false },
  'wrong-type': { email_verified: 'true' },
  nonce: { nonce: 'mismatch' },
  audience: { aud: 'another-client' },
  issuer: { iss: 'https://another.example.org' },
  expired: { exp: Math.floor(Date.now() / 1000) - 600 },
  userinfo: { email: undefined, email_verified: undefined },
  subject: { email: undefined, email_verified: undefined },
  // An unverified ID token must not be rescued by UserInfo.
  'unverified-userinfo': { email: undefined, email_verified: false },
  // UserInfo may only confirm the address in the ID token, not replace it.
  mismatch: { email: 'guest@example.net', email_verified: undefined },
};

export function mockProvider(metadata = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'one', alg: 'RS256', use: 'sig' };
  const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
  return async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, issuer);
    const headers = new Headers(init?.headers);
    if (url.pathname === '/.well-known/openid-configuration') {
      return Response.json({
        issuer,
        authorization_endpoint: issuer + '/authorize',
        token_endpoint: issuer + '/token',
        userinfo_endpoint: issuer + '/userinfo',
        jwks_uri: issuer + '/keys',
        code_challenge_methods_supported: ['S256'],
        id_token_signing_alg_values_supported: ['RS256'],
        ...metadata,
      });
    }
    if (url.pathname === '/keys') return Response.json({ keys: [jwk] });
    if (url.pathname === '/userinfo') {
      // The `subject` scenario answers for someone else.
      const sub = headers.get('authorization') === 'Bearer subject' ? 'bob' : 'alice';
      return Response.json({ sub, email: 'user@example.org', email_verified: true });
    }
    assert.equal(url.pathname, '/token');
    const params = new URLSearchParams(init.body);
    if (metadata.token_endpoint_auth_methods_supported?.[0] === 'client_secret_post') {
      assert.equal(params.get('client_secret'), 'sample-secret');
    } else {
      const [scheme, credentials] = headers.get('authorization').split(' ');
      assert.equal(scheme, 'Basic');
      assert.equal(decodeURIComponent(Buffer.from(credentials, 'base64').toString()), 'sample-client:sample-secret');
    }
    assert.equal(params.get('redirect_uri'), origin + '/oauth2/callback');
    const [scenario, nonce, challenge] = params.get('code').split('.');
    assert.equal(createHash('sha256').update(params.get('code_verifier')).digest('base64url'), challenge);
    const now = Math.floor(Date.now() / 1000);
    const claims = JSON.parse(
      JSON.stringify({
        iss: issuer,
        sub: 'alice',
        aud: 'sample-client',
        exp: now + 300,
        iat: now,
        nonce,
        email: 'User@example.org',
        email_verified: true,
        ...claimsFor[scenario],
      }),
    );
    const content = encode({ alg: 'RS256', kid: 'one' }) + '.' + encode(claims);
    const signature = sign('RSA-SHA256', Buffer.from(content), privateKey);
    if (scenario === 'signature') signature[0] ^= 1;
    return Response.json({
      id_token: content + '.' + signature.toString('base64url'),
      token_type: 'Bearer',
      access_token: scenario,
    });
  };
}
