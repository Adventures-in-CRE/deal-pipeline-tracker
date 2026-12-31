# Runbook

How the Deal Pipeline is run. Agents do these steps; the commands are run from the repo in Git Bash.

## What is where

| Thing | Where |
|---|---|
| Server | DigitalOcean droplet `deal-pipeline` (nyc3, 1 CPU, 2 GB). `ssh deal-pipeline` with `~/.ssh/deal_pipeline` |
| Cost | $12 plus $2.40 weekly backups = $14.40 a month |
| Address | https://pipeline.example.com, through a Cloudflare Tunnel |
| Sign-in | Cloudflare Access, emailed one-time codes, two people |
| Secrets | `~/.secrets/deal-pipeline/` and `/etc/deal-pipeline/` on the server, readable by root only |
| Releases | `/opt/deal-pipeline/releases/`, five newest kept |
| Dumps | `/var/backups/deal-pipeline/` on the server, 14 days |

## Processes

| Container | Database login | Can reach |
|---|---|---|
| `api` (3000) | `app_human` | database, internet |
| `mcp` (3001) | `app_agent` | database, internet; not `api` |
| `migrate` (runs, then exits) | `owner` | database |
| `db` | | nothing outside |
| `cloudflared` | none | `api`, `mcp`; not the database |

No live container publishes a port. The server accepts SSH only.

## SSH

Port 22 is open to every address, because we have no confirmed fixed address to limit it to, and a wrong list would lock us out. What protects it:

- Keys only. Passwords are off, and one key is installed: `~/.ssh/deal_pipeline`.
- Three tries per connection and 30 seconds to sign in.
- Five failures in ten minutes bans that address for an hour, and longer each time it returns, up to a week.

```bash
ssh deal-pipeline 'fail2ban-client status sshd'             # who is banned
ssh deal-pipeline 'fail2ban-client set sshd unbanip <ip>'   # from another address
```

If we are banned ourselves, wait an hour or use the DigitalOcean Recovery Console.

## Everyday commands

```bash
bash infra/deploy.sh origin/main     # deploy a merged version
bash infra/rollback.sh               # put the previous version back
ssh deal-pipeline /opt/deal-pipeline/current/infra/server/release.sh status
ssh deal-pipeline /opt/deal-pipeline/current/infra/server/healthcheck.sh
ssh deal-pipeline 'docker logs --tail 100 deal-pipeline-api-1'
```

A deploy builds the image, dumps the database, runs migrations, starts the new version and waits for it to report healthy. If it is not healthy, the previous version goes back automatically. Rollback changes code only, never the database, so each migration must work with the release before it.

## Stop the agent at once

```bash
ssh deal-pipeline 'docker stop deal-pipeline-mcp-1'     # people keep working
ssh deal-pipeline 'docker start deal-pipeline-mcp-1'
```

A deploy or rollback also starts it again. To cut off one connection, see `infra/AGENT-AUTH.md`.

## Backups and restore

- Nightly dump at 07:15 UTC, plus one before each deploy. Kept 14 days.
- DigitalOcean takes a weekly image of the whole server on Sundays and keeps it 28 days.
- **Known gap:** the dumps sit on the same server. If the server is lost, the newest copy is the weekly image, up to seven days old.

```bash
ssh deal-pipeline 'ls -1t /var/backups/deal-pipeline | head'
# Test: restores into a scratch database, prints row counts, drops it
ssh deal-pipeline '/opt/deal-pipeline/current/infra/server/restore.sh /var/backups/deal-pipeline/<file>'
# Real: replaces the live database; the old one is kept under a new name
ssh deal-pipeline '/opt/deal-pipeline/current/infra/server/restore.sh /var/backups/deal-pipeline/<file> --replace-live'
```

Replacing live data loses anything entered after the dump. Get the pipeline owner's go-ahead first.

## Health

A timer checks every five minutes: containers, disk, age of the last dump, and that the public address turns strangers away. **It writes to the server log only; it does not alert anyone.**

```bash
ssh deal-pipeline 'systemctl --failed; journalctl -u deal-pipeline-health -n 20 --no-pager'
```

## Private test copy

The same build beside live, with its own database, passwords and networks. It has no public address and does not start after a server restart. The app runs its production code: a small stand-in for Cloudflare Access (`infra/test-access/`) signs people in with a test-only key that live does not trust.

```bash
bash infra/push-secrets.sh --test                 # once
T='STACK=test /opt/deal-pipeline/current/infra/server/release.sh'
ssh deal-pipeline "$T up"                         # run the live build as the test copy
bash infra/deploy.sh <git-ref> --test             # or try a version that is not live
ssh deal-pipeline "$T samples"                    # load the 14 fictional deals
ssh -N -L 4000:127.0.0.1:4000 -L 4001:127.0.0.1:4001 -L 4002:127.0.0.1:4002 -L 4003:127.0.0.1:4003 -L 4004:127.0.0.1:4004 -L 4005:127.0.0.1:4005 deal-pipeline   # keep open
bash infra/check-test-copy.sh                     # sign-in checks; close the tunnel above first
ssh deal-pipeline "$T down"                       # stop, keep its data
ssh deal-pipeline "$T wipe"                       # stop and delete its data
```

| Address | Signed in as |
|---|---|
| http://localhost:4000 | Alex, admin |
| http://localhost:4002 | Sam, member |
| http://localhost:4003 | Someone not on the list |
| http://localhost:4004 | Nobody; send your own headers |
| http://localhost:4001/mcp | The agent, by service token |
| http://localhost:4005/mcp | The agent, authorized by Sam |

For forged-token tests: `ssh deal-pipeline 'docker exec deal-pipeline-test-access-1 node mint.mjs expired'`. Run it without a kind to see a good token, or with an unknown one to list the kinds.

`backup.sh`, `restore.sh`, `clean-start.sh` and `verify-isolation.sh` act on the test copy when run with `STACK=test`. Live refuses to deploy, roll back or publish if its settings trust anything but Cloudflare Access.

## Return live to clean starting data

```bash
ssh deal-pipeline /opt/deal-pipeline/current/infra/server/release.sh samples       # load the 14 fictional deals
ssh deal-pipeline /opt/deal-pipeline/current/infra/server/clean-start.sh save      # after loading the samples, before testing
ssh deal-pipeline /opt/deal-pipeline/current/infra/server/clean-start.sh restore   # before handover
```

Restore first takes a dump, then swaps the clean data in and applies any newer migrations. The tested database is kept on the server as `replaced_<time>`; nothing in its history is deleted.

## Changing a secret

Replace the file in `~/.secrets/deal-pipeline/`, run `bash infra/push-secrets.sh`, then deploy. For a database password, first change it in Postgres with `ALTER ROLE ... PASSWORD`; the env file alone does not do that. Never put a secret in a command line, log or chat.

## Building the server again

1. `bash infra/provision.sh` (set `DO_TEAM` first; stops if the price is above $14.40 or the team is wrong).
2. Point the `deal-pipeline` entry in `~/.ssh/config` at the new address, copy `infra/server/bootstrap.sh` to the server and run it as root. Restart the server if it asks.
3. `bash infra/push-secrets.sh`, then `bash infra/deploy.sh`.
4. Run `infra/server/install-timers.sh` on the server.
5. Restore the latest dump if there is one.
6. Run `check-access.sh`, then `release.sh publish` on the server.

Security updates install daily and the server may restart itself at 08:30 UTC. Containers start again on their own.

## Cloudflare

| Item | Value |
|---|---|
| Access team | `your-team.cloudflareaccess.com` |
| Sign-in method | Emailed one-time code only |
| Applications | `Deal Pipeline` (whole hostname), `Deal Pipeline agent (/mcp)` |
| Tunnel | `deal-pipeline` |
| DNS | One record: CNAME `pipeline` to the tunnel, proxied |

**Never turn on "deny unmatched requests"** in the Access settings. It would block every other site in the same Cloudflare account.

```bash
bash infra/check-access.sh           # acts as a stranger, then as the agent
ssh deal-pipeline /opt/deal-pipeline/current/infra/server/release.sh unpublish   # take the address offline
ssh deal-pipeline /opt/deal-pipeline/current/infra/server/release.sh publish     # only if check-access passes
ssh deal-pipeline /opt/deal-pipeline/current/infra/server/verify-isolation.sh    # each process holds only its own login
```

To add or remove a person, change the policy `Deal Pipeline: listed people` **and** the app's own list. Both must agree.
