# @deal-pipeline/mcp

How AI agents reach the Deal Pipeline: a Streamable HTTP MCP server at `https://pipeline.example.com/mcp`.

Every caller is the agent, whoever signed in. All rules live in `packages/core`; this package has no SQL and repeats none of them.

## Connect Claude

You need to be one of the two listed people.

**Claude (web, desktop, mobile)**

1. Open the connectors page and choose **Add**, then **Add custom connector**. On a Team or Enterprise plan an owner does this in **Organization settings > Connectors > Add > Custom > Web**, and each person then clicks **Connect**.
2. Enter `https://pipeline.example.com/mcp`, exactly. Click **Continue**.
3. For the sign-in method choose **OAuth**, then **Automatic registration (DCR)**. Click **Add**.
4. Click **Connect**. Enter your email on the Cloudflare page, then the code it sends you.
5. Turn the connector on in a chat and ask: "What needs a decision in the pipeline?"

**Claude Code**

```bash
claude mcp add --transport http deal-pipeline https://pipeline.example.com/mcp
```

Then run `/mcp` inside Claude Code, choose `deal-pipeline` and sign in.

**Add the skill.** `skills/pipeline-analyst/SKILL.md` teaches the agent how the team works. In Claude Code, copy the `pipeline-analyst` folder to `~/.claude/skills/`. In Claude, upload it as a skill. The server also sends a short version of the rules to every client.

Sign-in lasts about two weeks, then Claude asks again.

## Connect another MCP app

**If it supports OAuth for remote MCP servers:** give it the same address and sign in the same way. Apps that run on your own computer need nothing else. For an app hosted on a website, its callback address must be listed first; see "Connecting an app other than Claude" in `infra/AGENT-AUTH.md`.

**If it can only send fixed headers:** use a service token. Issue one per app, so each can be cut off alone. Set these two headers from the app's secret storage, never in a shared file or chat:

```
CF-Access-Client-Id: <id>
CF-Access-Client-Secret: <secret>
```

Give the agent the text of `skills/pipeline-analyst/SKILL.md` as its instructions. It names no particular AI app.

To disconnect an agent, see "Revoking" in `infra/AGENT-AUTH.md`.

## Tools

| Read | Add | Change |
|---|---|---|
| `find_deals`, `read_deal`, `read_history`, `monday_summary`, `list_my_requests` | `add_deal`, `add_note`, `add_question`, `add_deadline`, `request_move`, `run_buy_box` | `update_facts`, `move_deal` (New, Screening, Underwriting), `rename_deal`, `finish_deadline` |

Approving, declining, settling duplicates, confirming a deal is separate and the list of people are not offered.

Each result has two parts: a sentence in this server's own fixed words, then JSON with `warnings` and `data`. Anything another person wrote is only ever in the JSON, marked as untrusted.

## Run

| Setting | |
|---|---|
| `DATABASE_URL` | Must log in as `app_agent` |
| `PUBLIC_ORIGIN` | The address clients use; its host is the only `Host` accepted |
| `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | The `/mcp` Access application |
| `HOST`, `PORT` | Default `127.0.0.1`, `3001` |
| `ALLOWED_ORIGINS` | Optional extra browser origins, comma-separated |

`node dist/server.js` starts it. It refuses to start if a setting is missing or unsafe. It keeps no sessions, writes no files and has no test sign-in: the private test copy runs the same code behind a stand-in for Cloudflare Access (see `docs/RUNBOOK.md`).

`GET /healthz` returns `{"ok":true}`, or 503 with `{"ok":false}` when the database does not answer.

Logs are one JSON line per tool call (tool, result, who authorized the connection) and per refusal. They never hold tokens, arguments or deal text.

## Limits

- 256 KB per request, one message per request.
- The two-person list is enforced by the Cloudflare Access policy. This server cannot read the app's own list, because its database login is not allowed to.

`pnpm test` runs a real MCP client over HTTP against a real Postgres 17.
