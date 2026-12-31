// Stands in for the app so the deploy path can be proved. It never shows data.
// It checks the Access assertion the same way the real app must (see infra/AGENT-AUTH.md).
import { createServer } from 'node:http';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import pg from 'pg';
const { DATABASE_URL, PORT, HOST = '0.0.0.0', CF_ACCESS_TEAM_DOMAIN: issuer, CF_ACCESS_AUD: audience } = process.env;
const mode = process.argv[2];
const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 2, connectionTimeoutMillis: 3000 });
pool.on('error', () => {});

if (mode === 'migrate') {
  await pool.query('SELECT 1');
  await pool.end();
  console.log('placeholder: nothing to migrate');
} else {
  if (Object.keys(process.env).some((k) => k.startsWith('DEV_SIGN_IN'))) throw new Error('A development sign-in setting is present');
  if (!issuer || !audience) throw new Error('CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are required');
  const keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer));
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body) + '\n');
  };
  createServer(async (req, res) => {
    if (req.url === '/healthz') {
      const ok = await pool.query('SELECT 1').then(() => true, () => false);
      return send(res, ok ? 200 : 503, { ok });
    }
    try {
      const { payload } = await jwtVerify(req.headers['cf-access-jwt-assertion'] ?? '', keys, { issuer, audience, algorithms: ['RS256'] });
      send(res, 200, { process: mode, message: 'Deal Pipeline is being set up.', signedInBy: payload.email ? 'person' : payload.common_name ? 'service token' : 'unknown' });
    } catch (e) {
      send(res, 401, { process: mode, error: 'refused', reason: e.code ?? 'invalid' });
    }
  }).listen(Number(PORT), HOST);
  process.on('SIGTERM', () => process.exit(0));
}
