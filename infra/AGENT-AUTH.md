# How an agent signs in to `/mcp`

What has and has not been tested is listed at the end.

## The rule

Whoever connects through `/mcp` is the agent. A person may authorize the connection, but none of that person's rights come with it.

This rests on five separate barriers, so a mistake in one does not break the rule:

1. **Separate audience.** `/mcp` is its own Cloudflare Access application with its own audience value (AUD). The people API accepts only its own AUD, so a token issued for `/mcp` is refused there.
2. **The tunnel checks the audience too.** `cloudflared` refuses a request whose AUD does not match the process it is going to. This matters: Access treats `/MCP` and `//mcp` as the agent application, but the tunnel routes them to the people API. In testing, only the AUD check stopped the agent's token there, so the API's own check must stay.
3. **Separate process and network.** `mcp` runs in its own container and has no network route to `api`.
4. **Separate database login.** `mcp` holds only the `app_agent` password. Postgres refuses gated moves and approvals to that role.
5. **No identity in the code path.** The MCP server passes a fixed agent actor to `packages/core`. The email in a token is written to the log and the record's source only. It never selects an actor, a role or a permission.

## Two ways to connect

| | OAuth (preferred) | Service token (fallback) |
|---|---|---|
| For | Claude and any harness that supports MCP OAuth | Harnesses that can only send fixed headers |
| Set up by | Adding the URL and signing in with an emailed code | Pasting two headers |
| Who may | The two listed people | Whoever holds the credential |
| Access policy | Allow, two exact emails | Service Auth, one named token |
| To cut off | See Revoking | Disable or delete the token |

Both reach the same server as the same agent.

### OAuth

Cloudflare calls this Managed OAuth. It is marked beta. Access is the authorization server; we write no OAuth code.

1. The client calls `https://pipeline.example.com/mcp` and gets a `401` with a `WWW-Authenticate` header.
2. It reads the discovery documents, registers itself, and opens a browser. Cloudflare answers discovery at the edge and supports PKCE (S256).
3. The person signs in with an emailed code. Only the two listed addresses pass.
4. The client receives an opaque token. Cloudflare checks it on each request and sends our server a signed assertion.

Clients must support RFC 8707 resource indicators.

Settings on the `/mcp` application (`oauth_configuration`):

| Setting | Value | Why |
|---|---|---|
| `enabled` | `true` | |
| `dynamic_client_registration.enabled` | `true` | Harnesses register themselves |
| `dynamic_client_registration.allow_any_on_localhost`, `allow_any_on_loopback` | `true` | Desktop and command-line harnesses return to the same computer |
| `dynamic_client_registration.allowed_uris` | Exact callback addresses of hosted harnesses, Claude first | An unlisted website cannot receive a token |
| `grant.access_token_lifetime` | `15m` | Policy is checked again at each refresh |
| `grant.session_duration` | `336h` | Sign in again every two weeks |
| `device_authorization.enabled` | `false` | Not needed, and easier to abuse |

## Connecting an app other than Claude

Which case applies depends on where the app sends people after sign-in (its callback address).

**Runs on the person's own computer** (command-line and desktop tools that return to `localhost` or `127.0.0.1`): nothing to set up. Give it `https://pipeline.example.com/mcp` and sign in.

**Hosted on a website:** its callback address must be listed first.

1. Get the exact callback address from the vendor's own documentation, not from a message or an error page. Whoever controls that address can receive an agent connection, so the pipeline owner approves each one.
2. Using the Cloudflare connector, read the application `Deal Pipeline agent (/mcp)`, add the address to `oauth_configuration.dynamic_client_registration.allowed_uris`, and write the whole application back. An update replaces everything, so a missing field is lost. Use the full address, without a `/*` ending.
3. Run `bash infra/check-access.sh`, then connect the app.
4. To withdraw it, remove the address. That stops new registrations; it has not been shown to end a connection already made.

**Cannot do OAuth, or does not support RFC 8707:** use a service token.

## The service token (fallback)

**Use.** The app sends two fixed headers with every request:

| Header | Value in `~/.secrets/deal-pipeline/` |
|---|---|
| `CF-Access-Client-Id` | `agent-fallback-client-id.txt` |
| `CF-Access-Client-Secret` | `agent-fallback-client-secret.txt` |

Enter them in the app's own secret settings, never in a prompt, a chat or a URL. Create a separate token for each app, named after it, so each can be cut off alone. A token belongs only in the policy `Deal Pipeline agent: service tokens`, never in the people policy.

**Revoke.** Disable it (`enabled: false`) to pause, or delete it for good. If it is deleted, first take it out of the policy. A deleted token was refused at the first check, two seconds later.

**Renew.** `deal-pipeline-agent-fallback` expires after one year. Nothing sends a reminder, so put the date in your calendar. All of this uses the Cloudflare connector:

| Need | Call on `/access/service_tokens/{id}` | Effect |
|---|---|---|
| Keep it going | `POST .../refresh` | One more year from that day; same secret, so the app needs no change |
| Replace the secret | `POST .../rotate` | New secret, same ID. The old one stops at once unless `previous_client_secret_expires_at` allows an overlap |

If a secret may have leaked, rotate with no overlap. `create` and `rotate` return the secret in plain text: encrypt it to a local key inside the call, as was done at setup, so it never appears in a chat or log.

## What the MCP server must check

On every request, before reading the body:

1. Read `Cf-Access-Jwt-Assertion`. Missing means `401`.
2. Verify RS256 using `${CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`. Choose the key by `kid`; refetch once on an unknown `kid`. Cloudflare rotates keys about every six weeks.
3. Require `iss` equal to `CF_ACCESS_TEAM_DOMAIN`, `aud` containing this app's `CF_ACCESS_AUD`, a valid `exp`, and `type` equal to `app`.
4. Record who authorized it, for the audit trail only: `email` for OAuth, or `common_name` (the token's client ID, with an empty `sub`) for a service token. If neither is present, refuse.
5. Act as the agent. Always.

Also:

- Refuse to start in production when `CF_ACCESS_TEAM_DOMAIN` or `CF_ACCESS_AUD` is missing.
- Ignore `Cf-Access-Authenticated-User-Email`, cookies, and any actor, role or email in tool arguments.
- Reject a request whose `Origin` header is present and not on an allowed list.
- Do not build OAuth endpoints or send our own `WWW-Authenticate` header; Access does both.
- Never log the assertion or credentials.

## The people API's side

- Accept only the people application's AUD.
- Require an `email` claim, then check the server's own allowlist. A service token has no email, so it fails here even if a policy were set up wrongly.

## Never do this

**Do not turn on Managed OAuth for the people application (the whole hostname).** An agent could then obtain a token carrying a person's identity and the people API's audience. That defeats barrier 1 and the product's hardest rule. If discovery fails with OAuth on the `/mcp` application alone, use the service token and raise it with the pipeline owner.

## Revoking

- **Service token:** disable or delete it. Check that a call then fails.
- **OAuth, one person:** revoke their Access session, or remove them from the `/mcp` policy. Cloudflare says policy is checked at each refresh, so allow for one access-token lifetime (15 minutes).
- **Everything, at once:** stop the `mcp` container. People keep working. The command is in `docs/RUNBOOK.md`.

Cloudflare advertises a standard OAuth revocation address, which a client can use to give up its own token. We have not tested it, and Cloudflare's page does not describe an administrator cutting off a single OAuth grant.

## Identifiers (not secret)

| | |
|---|---|
| Team domain | `https://your-team.cloudflareaccess.com` |
| People AUD | `<from your Access application>` |
| `/mcp` AUD | `<from your Access application>` |
| Fallback token | `deal-pipeline-agent-fallback`, expires after one year. Values are in `~/.secrets/deal-pipeline/agent-fallback-*.txt` |

## Tested on 2026-12-31

- Strangers are turned away on every path tried, including odd spellings of `/mcp` and forged headers. Repeat with `bash infra/check-access.sh`.
- Discovery works with OAuth on the `/mcp` path alone. The people application does not need it.
- Client registration accepts Claude's callback and `localhost`, and refuses an unlisted website.
- The service token reaches `/mcp`, and the signed assertion verifies there with the `/mcp` AUD.
- The same token is refused at `/` and `/api`, and through `/MCP`, `/Mcp/x`, `//mcp` and `/x/../mcp`.
- A deleted service token was refused within two seconds, while the other kept working.
- Refresh and rotate worked on a throwaway token. We checked the new expiry, the unchanged ID and the changed secret, but did not sign in with the rotated secret.
- Pipeline's real API, in the private test copy, refused agent, expired, wrong-audience, wrong-issuer, wrong-key and unsigned tokens. Repeat with `bash infra/check-test-copy.sh`.

## Not tested

- A person signing in, in a browser or through Claude. Both need a listed person's emailed code.
- So these are also open: what the assertion holds after OAuth, that a token issued to a person for `/mcp` is refused by the people API, and how long an OAuth connection lasts after someone is removed.

## Sources

Cloudflare docs: Managed OAuth; Service tokens; Application token; Validate JWTs; Application paths (all under `developers.cloudflare.com/cloudflare-one/access-controls/`).
