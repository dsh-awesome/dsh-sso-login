// Offline OIDC provider. A test code carries the claims scenario, nonce and PKCE challenge.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const issuer = process.env.DSH_TEST_ISSUER ?? 'https://id.example.org';
export const host = process.env.DSH_TEST_HOST ?? 'dsh.example.org';
export const origin = 'https://' + host;

export async function settings(dir) {
  const files = {
    'provider.env': 'OAUTH2_PROXY_OIDC_ISSUER_URL=' + issuer,
    'client-id': 'sample-client',
    'client-secret': 'sample-secret',
    'allowed-emails': 'user@example.org\nother+test@example.net',
  };
  for (const [file, value] of Object.entries(files)) {
    await writeFile(join(dir, file), value + '\n', { mode: 0o600 });
  }
}

export function callbackPath(location, scenario = 'success') {
  const params = new URL(location).searchParams;
  assert.equal(params.get('redirect_uri'), origin + '/oauth2/callback');
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(params.get('response_type'), 'code');
  assert.equal(params.get('scope'), 'openid profile email');
  const code = [scenario, params.get('nonce'), params.get('code_challenge')].join('.');
  return '/oauth2/callback?' + new URLSearchParams({ code, state: params.get('state') });
}

export function mockProvider(overrides = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'one', alg: 'RS256', use: 'sig' };
  const json = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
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
        ...overrides,
      });
    }
    if (url.pathname === '/keys') return Response.json({ keys: [jwk] });
    if (url.pathname === '/userinfo') {
      const sameSubject = headers.get('authorization') === 'Bearer userinfo';
      return Response.json({ sub: sameSubject ? 'alice' : 'bob', email: 'user@example.org', email_verified: true });
    }
    assert.equal(url.pathname, '/token');
    const params = new URLSearchParams(init.body);
    if (overrides.token_endpoint_auth_methods_supported?.[0] === 'client_secret_post') {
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
    const claims = {
      iss: issuer,
      sub: 'alice',
      aud: 'sample-client',
      exp: now + 300,
      iat: now,
      nonce,
      email: 'User@example.org',
      email_verified: true,
    };
    if (scenario === 'other') claims.email = 'other+test@example.net';
    if (scenario === 'guest') claims.email = 'guest@example.net';
    if (scenario === 'denied') claims.email = 'denied@example.org';
    if (scenario === 'unverified') claims.email_verified = false;
    if (scenario === 'wrong-type') claims.email_verified = 'true';
    if (scenario === 'nonce') claims.nonce = 'mismatch';
    if (scenario === 'audience') claims.aud = 'another-client';
    if (scenario === 'issuer') claims.iss = 'https://another.example.org';
    if (scenario === 'expired') claims.exp -= 1000;
    if (scenario === 'userinfo' || scenario === 'subject') {
      delete claims.email;
      delete claims.email_verified;
    }
    const content = json({ alg: 'RS256', kid: 'one' }) + '.' + json(claims);
    const signature = sign('RSA-SHA256', Buffer.from(content), privateKey);
    if (scenario === 'signature') signature[0] ^= 1;
    return Response.json({
      id_token: content + '.' + signature.toString('base64url'),
      token_type: 'Bearer',
      access_token: scenario,
    });
  };
}
