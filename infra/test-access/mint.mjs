// Prints a token for security tests: mint.mjs <good|agent|expired|wrong-audience|wrong-issuer|wrong-key|unsigned|unlisted> [email]
import { generateKeyPairSync } from 'node:crypto';
import { AUD, mint } from './token.mjs';
const [kind = 'good', email = 'sam@example.com'] = process.argv.slice(2);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const kinds = {
  good: () => mint({ email }),
  agent: () => mint({ aud: AUD.mcp, service: 'test-agent.access' }),
  expired: () => mint({ email, expiresIn: -300 }),
  'wrong-audience': () => mint({ email, aud: AUD.mcp }),
  'wrong-issuer': () => mint({ email, issuer: 'https://evil.test' }),
  'wrong-key': () => mint({ email, signingKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey }),
  unsigned: () => `${b64({ alg: 'none', kid: 'test' })}.${b64({ iss: 'https://access.test:8443', aud: [AUD.web], email, type: 'app', iat: 1, exp: 4102444800 })}.`,
  unlisted: () => mint({ email: 'stranger@example.test' }),
};
if (!kinds[kind]) { console.error(`kinds: ${Object.keys(kinds).join(', ')}`); process.exit(64); }
console.log(await kinds[kind]());
