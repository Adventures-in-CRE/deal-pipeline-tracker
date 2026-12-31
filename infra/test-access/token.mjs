// Makes test-only sign-in tokens in Cloudflare Access's shape. Live never trusts this issuer or key.
import { createPrivateKey, createPublicKey, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { exportJWK, SignJWT } from 'jose';
export const ISSUER = 'https://access.test:8443';
export const AUD = { web: 'test-web', mcp: 'test-mcp' };
const key = createPrivateKey(readFileSync('/tls/sign.pem'));
export const jwks = { keys: [{ ...(await exportJWK(createPublicKey(key))), kid: 'test', alg: 'RS256', use: 'sig' }] };
export function mint({ aud = AUD.web, email, service, issuer = ISSUER, expiresIn = 300, signingKey = key }) {
  const now = Math.floor(Date.now() / 1000);
  const claims = service ? { type: 'app', common_name: service } : { type: 'app', email, identity_nonce: 'test', country: 'US' };
  return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'test' }).setIssuer(issuer).setAudience([aud])
    .setSubject(service ? '' : randomUUID()).setIssuedAt(now - 600).setNotBefore(now - 600).setExpirationTime(now + expiresIn).sign(signingKey);
}
