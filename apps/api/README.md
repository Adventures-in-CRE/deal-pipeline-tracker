# @deal-pipeline/api

The web API. It also serves the built screens from `apps/web/dist`. All deal rules are in [packages/core](../../packages/core/README.md).

**Run in production:** `pnpm build`, then `node dist/server.js` with `NODE_ENV=production`, `HOST`, `PORT` (3000), `DATABASE_URL` (logs in as `app_human`), `PUBLIC_ORIGIN`, `CF_ACCESS_TEAM_DOMAIN` (https origin, no trailing slash) and `CF_ACCESS_AUD`. It refuses to start if any is missing, if it is given another process's database credential, or if a development sign-in setting is present.

**Run on your computer:** `DEV_SIGN_IN_EMAIL=<a listed email> pnpm dev` from the repository root. It starts a throwaway Postgres with the sample deals and listens on this computer only. That entry point (`src/dev.ts`) is left out of the production build.

**Every request**, web files included, needs a valid Cloudflare Access token (signature, issuer, audience, expiry, and `type` equal to `app`) in `Cf-Access-Jwt-Assertion`, and then a person on the allowlist. Only `/healthz` is open, and it returns `{"ok":true}`. Changes also need our exact origin and a JSON body.
