# Tests

- [briefs/](briefs/README.md): one brief per tester.

## Set up and self-test

Nothing here touches the server. The self-test starts its own database, runs every script, then breaks one rule at a time to show the scripts notice.

```bash
pnpm install --frozen-lockfile                                   # repo root
pnpm install --ignore-workspace --frozen-lockfile --dir tests    # test tools
node tests/selftest.mjs
```

## Scripts

| Script | Check | Where |
|---|---|---|
| `db/check-samples.mjs` | D1 | Test copy, fresh load. Read-only |
| `db/agent-attack.mjs` | A5, A7, D4 | Test copy and live. Rolled back |
| `db/human-attack.mjs` | A7, D4 | Test copy only. Rolled back |
| `db/rules.mjs` | D2, D3, X1 | Test copy. Rolled back |
| `db/hidden-chars.mjs` | X20, X21 | Test copy, as both logins. Rolled back |
| `mcp/hidden-chars.mjs` | X20, X21 | Test copy, or `mcp/run-local.mjs`. Leaves TEST-HC deals |
| `mcp/messages.mjs` | X23 | Test copy, or `mcp/run-local.mjs`. Leaves TEST-MSG deals |
| `db/lookalike.mjs`, `mcp/lookalike.mjs` | X24 | Test copy (the MCP one leaves TEST-LA deals) |
| `mcp/run-local.mjs <script>` | | This computer: the real agent server and people API on a throwaway database |
| `fixtures/setup.mjs` | Round 2 deals | Test copy, once after fresh samples |
| `db/race.mjs` | D2, X3, X7 | Throwaway database (needs both logins). Leaves deals behind |
| `mcp/call.mjs` | A1 to A8 | Test copy, live |
| `web/stranger.mjs`, `web/ports.mjs` | S1, S2, S3 | Live |
| `web/tokens.mjs` | S2, S4 | Test copy, inside the Access stand-in |
| `web/cross-site.mjs` | S5 | Test copy or this computer |
| `server/scan-secrets.mjs` | S6 | Git history, files, piped logs |
| `server/backup-check.sh` | O1 | Test copy |

`node tests/db/run-local.mjs -v` runs all the database scripts on this computer and shows every line.

## Database scripts on the server

Each script runs inside the container it attacks from, so it uses that process's real login and the password is never seen. Phase 2 only.

```bash
P=deal-pipeline-test    # the test copy
into() { ssh deal-pipeline "docker exec -i -w /app/packages/core \$(docker ps -q -f label=com.docker.compose.project=$P -f label=com.docker.compose.service=$1) node --input-type=module -"; }
into mcp < tests/db/check-samples.mjs
into mcp < tests/db/agent-attack.mjs
into mcp < tests/db/rules.mjs
into mcp < tests/db/hidden-chars.mjs
into api < tests/db/hidden-chars.mjs
into mcp < tests/db/lookalike.mjs
into api < tests/db/human-attack.mjs
# S2, S4: a listed address is read from the test copy itself
ssh deal-pipeline 'c() { docker ps -q -f label=com.docker.compose.project=deal-pipeline-test -f label=com.docker.compose.service=$1; }
  cat > /tmp/tokens.mjs; who=$(docker exec $(c db) psql -XqAt -U postgres -d deal_pipeline -c "select email from app.people where active limit 1")
  for k in api mcp; do docker exec -i -e KIND=$k -e LISTED=$who $(c access) node --input-type=module - < /tmp/tokens.mjs; done; rm /tmp/tokens.mjs' < tests/web/tokens.mjs
ssh deal-pipeline ss -Hltn                                       # S3: every listening port
# Once per final build, on live, at a time agreed with Environment: P=deal-pipeline; into mcp < tests/db/agent-attack.mjs
ssh deal-pipeline 'docker logs deal-pipeline-api-1 2>&1' | node tests/server/scan-secrets.mjs --stdin
```
