# Deal Pipeline Tracker

A shared acquisitions pipeline where your team and an AI agent work on the same deals. The agent keeps deals current over MCP. People make the decisions.

**The agent can never move a deal to LOI, Under Contract, Closed or Passed without a person's approval.** The server and the database both enforce it, so a mistake in one does not break the rule.

- Screens every deal against a buy box and shows which checks it meets, misses or can't answer yet
- Keeps unknown facts empty and flagged, and shows both figures when sources disagree
- Holds likely duplicates for a person instead of adding or merging them
- Shows what is new, stuck and waiting for a decision on one page
- Records who changed what, when and from which source, in a history nobody can edit

All sample deals, people and addresses in this repo are fictional.

## Try it on your computer

You need [Node 24](https://nodejs.org) and [pnpm](https://pnpm.io). There is no database to install.

Mac or Linux:

```
pnpm install --frozen-lockfile
DEV_SIGN_IN_EMAIL=alex@example.com pnpm dev
```

Windows (PowerShell):

```
pnpm install --frozen-lockfile
$env:DEV_SIGN_IN_EMAIL = "alex@example.com"
pnpm dev
```

Open the address it prints. It starts with the sample deals in a throwaway database. You are signed in as Alex, a made-up admin, with no password, so never put this mode on the internet. To check the code:

```
pnpm typecheck
pnpm test
```

## Make it yours

Change these before you deploy, or have your AI agent do it:

| What | Where |
|---|---|
| Who can get in | The people list at the end of `packages/core/migrations/003_rules.sql`. Change it **before the first deploy** |
| Your buy box | `docs/SPEC.md` for the rules, `packages/core` for the code and its tests |
| Your web address | Replace `pipeline.example.com` everywhere |
| Your Cloudflare Access team | Replace `your-team.cloudflareaccess.com` everywhere |
| Your firm's name | `apps/web/src/main.tsx` |

## Put it online

It was built for one small DigitalOcean server (about $14.40 a month with weekly backups when we set it up; check current prices) and Cloudflare for the web address and sign-in. The scripts create the server and deploy the app. You set up the Cloudflare tunnel and the two Access applications yourself.

1. [docs/RUNBOOK.md](docs/RUNBOOK.md): the server, deploys, backups and Cloudflare
2. [infra/AGENT-AUTH.md](infra/AGENT-AUTH.md): how the agent signs in, and why it stays separate from people
3. [apps/mcp/README.md](apps/mcp/README.md): connecting Claude or another MCP app
4. [skills/pipeline-analyst/SKILL.md](skills/pipeline-analyst/SKILL.md): the instructions to give your agent

Keep passwords, keys and tokens out of the repo. The scripts read them from `~/.secrets/deal-pipeline/`.

## Before you use it for real deals

This is shared as is, with no warranty. It has automated tests, but it has not had an independent security review. Known gaps:

- Database backups sit on the same server, apart from the weekly server image.
- The health check writes to a log and alerts nobody.
- Typing words into a price replaces the number. You get a warning, and the old price stays in history.

[docs/SPEC.md](docs/SPEC.md) holds the full rules and the expected result for every sample deal.

## License

[MIT](LICENSE). Use it, change it and share it; keep the copyright notice.
