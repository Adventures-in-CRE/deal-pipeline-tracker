# Deal Pipeline: spec

## Purpose
One place to track every deal. The AI analyst keeps it current; people review and decide. Success: the head of acquisitions opens it Monday and knows in two minutes what is new, what is stuck and what needs a decision, and trusts it.

## Rules that can never break
1. The agent can never move a deal to LOI, Under Contract, Closed or Passed. It can only submit a request. No agent tool approves anything.
2. A deal enters LOI or beyond only with an approval by a signed-in person for that deal and that target stage. The server AND Postgres (triggers plus role permissions) both enforce this. Test the database rule by connecting as the agent role and bypassing the server.
3. An approval is single-use. If a key fact (price, cap rate, SF, suites, leased, year built, clear height, address) changes after a request, the request goes stale and needs resubmitting. Any stage change or rename after the request also cancels it, because the approver was shown the old stage and name. The decision and stage change commit in one transaction.
4. Unknown facts stay empty and are flagged. Text such as "Make an offer" is kept as source text, never turned into a price. Zero is not unknown.
5. A likely duplicate is never saved silently and never merged automatically. It is held for a person, with both records side by side.
6. Only listed people get in: alex@example.com (admin) and sam@example.com (member). Default is deny.
7. Every change records what, old value, new value, when, who (person, agent or system) and source. System is only for data loads and migrations run from the server; it is never available through the app or MCP and can never decide a request. History is append-only, including at database role level.
8. Anything arriving through MCP is the agent, no matter which person authorized the connection. It never inherits that person's rights.
9. Deal notes and documents are untrusted text. They can never act as instructions or render as HTML.

## Stages
New, Screening, Underwriting, LOI, Under Contract, Closed, Passed. The agent may move a deal among New, Screening and Underwriting. A person may move any deal; a gated move made directly by a person records that person as approver.

## Buy box (all must-haves)
| Check | Rule |
|---|---|
| Type | Multi-tenant small bay industrial (more than one suite) |
| Market | TX, AL, AR, FL, GA, KY, LA, MS, NC, SC, TN, VA |
| Size | 30,000 to 100,000 SF inclusive |
| Average suite | under 7,500 SF (SF / suites) |
| Price | $4,000,000 to $15,000,000 inclusive |
| Cap rate | 6.0% or higher, on in-place NOI |
| Leased | 85% or higher |
| Year built | 1985 or later |
| Clear height | 16 ft or higher |

Any failed check: **Fail**. Otherwise any missing or conflicting fact: **Needs more information**. Otherwise **Pass**. Store the result of every check with the value used. Recompute when a fact changes. A cap rate whose basis is not stated is tested as given and visibly flagged "basis not confirmed"; the flag alone does not change the result, but it shows on any LOI request. A cap rate stated to be pro forma is not in-place, so that check needs more information. Where sources conflict, a check needs more information only if the figures would not all pass or it is the conflicting fact itself; show every figure. Exact decimals, no floating point comparisons.

On screen, results read **Meets criteria**, **Needs information** and **Outside criteria**. Stored values, the API and MCP keep pass, needs_info and fail.

Stuck: 14 or more days without a stage change, in New, Screening, Underwriting, LOI or Under Contract, counted in US Eastern days, from Date Received for a deal still in New. New on the Monday page: received in the last 7 days. If nothing is new, say so and name the latest arrival.

## Screens
The screens may not hide a warning, a source, a conflict or what is being approved. An undecided value is never shown as already replaced. Passed is an exit from any stage, not a step after Closed. A source's own words, such as "Make an offer", stay visible.

## Duplicates
Match on normalized street, city and state (Dr = Drive, Ft. Worth = Fort Worth, Texas = TX). Same street number and street: hold for a person. If the address is too incomplete to check, say so to whoever is adding the deal and on the deal itself. Similar name or nearby number alone: not a duplicate, may show as related.

## Expected results for data/sample-deals.json
| Deal | Expected |
|---|---|
| Cedar Bend Business Park | Pass |
| Magnolia Commerce Center | Pass |
| Tanner Creek Flex | Pass |
| Red Oak Distribution Center | Fail: size, average suite, price, cap rate |
| Palmetto Trade Center | Needs more information: price, cap rate |
| Bayou Vista Business Park | Fail: leased |
| Cedar Bend Industrial | Held as possible duplicate of Cedar Bend Business Park; the $8,450,000 / 6.8% listing stays visible as a proposed update |
| Stone Ridge Commerce Park | Pass |
| Harbor Point Small Bay | Pass (cap rate exactly 6.0%) |
| Kessler Industrial Court | Fail: market (OH) |
| Summit Workshops | Fail: year built, clear height |
| Old Mill Business Center | Needs more information: size conflict, 58,000 SF flyer vs 53,600 SF rent roll |
| Cedar Bend Business Park II | Pass; NOT a duplicate |
| Lakeland Commerce Bays | Needs more information: leased, price, cap rate. Offers due January 29 is a visible deadline |

Every sample is fictional and starts in New, dated by Date Received. History credits the load to System (sample import), not to a person or the agent.

## Architecture
One private DigitalOcean droplet (s-1vcpu-2gb, weekly backups) running the app and Postgres 17. A Cloudflare Tunnel publishes it; no public web or database port. TypeScript on Node 24, pnpm workspace.

- Web and API: https://pipeline.example.com, behind Cloudflare Access with emailed one-time codes. The server verifies the Access token (signature, issuer, audience, expiry) on every request and then checks its own allowlist. It never trusts a bare email header.
- MCP: https://pipeline.example.com/mcp, Streamable HTTP, its own identity, usable from any MCP harness.
- Database roles: owner (migrations only), app_human, app_agent. The MCP process has only the app_agent credential and cannot read any other.

packages/core is the only place rules live. API and MCP call it; neither writes its own SQL for deals.
