// Stands in for Cloudflare Access in the private test copy, so the app runs its production code unchanged.
// One localhost port per identity; each adds a signed token exactly where Access would.
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createServer as createTls } from 'node:https';
import { AUD, jwks, mint } from './token.mjs';
const PUBLIC_ORIGIN = 'https://pipeline.test';
const api = { host: 'api', port: 3000 }, mcp = { host: 'mcp', port: 3001 };
const ports = {
  4000: { to: api, token: { email: 'alex@example.com' } },
  4001: { to: mcp, token: { aud: AUD.mcp, service: 'test-agent.access' } },
  4002: { to: api, token: { email: 'sam@example.com' } },
  4003: { to: api, token: { email: 'stranger@example.test' } },
  4004: { to: null, token: null }, // no sign-in added: headers pass through as sent, for forged-token tests
  4005: { to: mcp, token: { aud: AUD.mcp, email: 'sam@example.com' } }, // agent connection a person authorized
};
createTls({ key: readFileSync('/tls/key.pem'), cert: readFileSync('/tls/cert.pem') }, (req, res) => {
  res.writeHead(req.url === '/cdn-cgi/access/certs' ? 200 : 404, { 'content-type': 'application/json' });
  res.end(req.url === '/cdn-cgi/access/certs' ? JSON.stringify(jwks) : '{}');
}).listen(8443, '0.0.0.0');

for (const [port, { to, token }] of Object.entries(ports)) {
  createServer(async (req, res) => {
    // Only the server's own localhost arrives from a network gateway. Other containers must not borrow an identity.
    if (!/\.1$/.test(req.socket.remoteAddress ?? '')) return res.writeHead(403).end();
    const headers = { ...req.headers, host: 'pipeline.test' };
    if (token) {
      for (const name of Object.keys(headers)) if (name.startsWith('cf-access-')) delete headers[name];
      headers['cf-access-jwt-assertion'] = await mint(token);
    }
    // The browser sees localhost; the app must see its public origin, or its cross-site check could not be tested.
    if ([`http://localhost:${port}`, `http://127.0.0.1:${port}`].includes(headers.origin)) headers.origin = PUBLIC_ORIGIN;
    const target = to ?? (/^\/mcp(\/|$|\?)/.test(req.url) ? mcp : api);
    const up = request({ ...target, method: req.method, path: req.url, headers }, (r) => {
      delete r.headers['strict-transport-security'];
      res.writeHead(r.statusCode, r.headers); r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(`${target.host} is not running\n`); });
    res.on('close', () => up.destroy());
    req.pipe(up);
  }).listen(Number(port), '0.0.0.0');
}
process.on('SIGTERM', () => process.exit(0));
