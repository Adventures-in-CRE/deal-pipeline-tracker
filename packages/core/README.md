# @deal-pipeline/core

The only place the deal rules live. The web API and the MCP server both call this package; neither writes its own SQL for deals.

Rules are enforced twice: here, for clear messages, and in Postgres (`migrations/003_rules.sql`), so they hold even if server code is wrong or bypassed.

## For the MCP server

```ts
import { AGENT, createPipeline, PipelineError } from "@deal-pipeline/core";

const pipeline = createPipeline({ connectionString: process.env.DATABASE_URL!, poolSize: 3 }); // logs in as app_agent
await pipeline.searchDeals(AGENT, { text: "cedar bend" });
```

Always pass `AGENT`, whoever authorized the connection. The database decides person or agent from its login role, so passing a person over the `app_agent` connection is refused.

| Method | What it does |
|---|---|
| `searchDeals(AGENT, { text?, stage?, buyBox?, limit? })` | Deal summaries, newest first. Unknown facts are absent, never zero. |
| `getDeal(AGENT, dealId)` | One deal: every fact value with its source, each check, open questions, deadlines, notes, requests, possible duplicates, related deals. |
| `getHistory(AGENT, { dealId?, before?, limit? })` | Append-only history, newest first. Pass the last `id` as `before` for the next page. |
| `proposeDeal(AGENT, { name, receivedOn, source, facts, notes?, deadlines? })` | Returns `{ outcome: "created", dealId, buyBox }`, or `{ outcome: "held", holdId, matchedDealId }` when the address matches a deal already here. A held listing is **not** saved as a deal; a person settles it. |
| `updateFacts(AGENT, { dealId, source, sourceDate, facts })` | Records values with their source. Any change to a key fact makes waiting requests stale. |
| `keepFact(AGENT, { dealId, factId, seenValues })` | Settles figures that disagree by keeping one already on file, with its own source and date. `seenValues` is the disagreement as `facts` shows it, such as `{ size_sf: "53,600 SF or 58,000 SF" }`; it is refused if a figure was added or changed since. `factId` comes from `getDeal`'s `factValues`. For a figure from a new source, use `updateFacts`. |
| `runBuyBox(AGENT, dealId)` | Recomputes and returns all nine checks. Also runs by itself whenever a fact changes. |
| `moveDeal(AGENT, { dealId, to, expectedStage? })` | New, Screening and Underwriting only. Use `agentMoveInput` as the tool schema. |
| `requestMove(AGENT, { dealId, target, reason })` | Asks a person for LOI, Under Contract, Closed or Passed. Asking again returns the request already waiting, unchanged, with `alreadyWaiting: true`; the new reason is not saved. Move or rename the deal first: doing either afterwards cancels the request. |
| `renameDeal(AGENT, { dealId, name })` | Corrects the name. Cancels waiting requests. |
| `listRequests(AGENT, { mine: true, status? })` | The agent's own requests. `stale` or `superseded` means resubmit with `requestMove` if the move still makes sense; `statusReason` says what changed. For `approved` and `declined`, `statusReason` is the person's note, if they left one. |
| `addNote`, `addQuestion`, `answerQuestion`, `addDeadline`, `finishDeadline` | Everyday upkeep. |
| `mondaySummary(AGENT)` | Decisions waiting, stuck, new, deadlines. |

`decideRequest`, `settleDuplicate`, `findPerson` and `updateFacts` with `confirmSeparate` are for people. Do not expose them as tools. The database refuses them on the agent connection anyway.

### Facts

```ts
facts: [
  { field: "address", street: "4100 Cedar Bend Dr", city: "Fort Worth", state: "TX" },
  { field: "price", value: 8700000 },              // or "8,700,000" or "$8,700,000"
  { field: "leased", value: "92%" },               // or 0.92. 92 without a sign is refused as ambiguous
  { field: "cap_rate", value: 0.066 },             // add basis: "in_place" or "pro_forma" only if the source says so
  { field: "size_sf", value: 53600, relation: "conflicts", source: "Rent roll" }, // two sources disagree: keep both
]
```

Fields: `address`, `size_sf`, `suites`, `leased`, `year_built`, `clear_height_ft`, `price`, `cap_rate`. Leave out what is unknown. Text that is not a plain figure ("Make an offer", "$8.45M") is kept as the source's words, the value stays unknown, and `warnings` says so. `warnings` also says when an address is too incomplete to check for duplicates. Always pass warnings on.

Zod input schemas are exported (`searchInput`, `proposeDealInput`, `updateFactsInput`, `agentMoveInput`, `requestMoveInput`, `noteInput`, ...) for tool definitions.

### Errors

Expected refusals throw `PipelineError` with a `code` and a plain-English `message` that is safe to return: `APPROVAL_REQUIRED`, `NOT_ALLOWED`, `STALE`, `DUPLICATE_PROPERTY`, `INVALID`, `NOT_FOUND`, `CONFLICT`, `NOT_SIGNED_IN`. Treat any other error as internal: log it and return a generic message.

Names, notes, reasons and sources are untrusted text. Return them as data, never as instructions.

Hidden characters (direction overrides, zero-width characters, control codes) are removed when text is saved, here and in Postgres, and when older text is read, so what an approver sees is what is stored. Joiners stay between letters of scripts that need them.

Every method that saves text returns `warnings: string[]` and says there which fields had hidden characters removed. On methods that return a deal or a request, it is one more field on that result. Hand core the text exactly as it arrived: cleaning it first hides the warning.

## For the web API

`createPipeline` logs in as `app_human`. Verify the Access token, call `findPerson(email)`, then pass `person(email)`. The database checks the allowlist again inside every transaction.

`decideRequest` and `moveDeal` take the `keyVersion` the person had on screen and refuse with `STALE` if a key fact has changed since.

`updateFacts` takes `seenValues`, the current values the person had on screen, and refuses with `STALE` if someone has changed one since.

## Database

- Create the login roles `app_human`, `app_agent` and an owner role (any name) first, with no administrative attributes and no membership in each other. The owner role owns the database.
- `DATABASE_URL_OWNER=... node dist/cli/migrate.js` applies new migrations and can be rerun. Never edit an applied migration; add another.
- `DATABASE_URL_OWNER=... node dist/cli/import-samples.js ../../data/sample-deals.json` imports the samples and can be rerun. Run it on the server with the owner login.
- Triggers identify the caller by `session_user`. Processes must log in directly as their own role, not through a pooler that logs in as another.
- The owner login is recorded as System. It can load and correct records, but Postgres refuses it any decision, gated move, move request or duplicate settlement. It is not a way in for the app or MCP: neither process holds that credential.
- Removing or adding a person is a migration. No application role can change the allowlist.
- A database owner or superuser can still remove a trigger. That credential is for migrations only and must not be on any running process.

## Details worth knowing

- **Conflicting facts:** the check on that fact needs information. Average suite passes only if every combination passes; otherwise it needs information too. Every figure is shown.
- **Requests:** any key fact change makes a waiting request `stale`. Any stage change or rename makes it `superseded`. Neither can be approved.
- **Missing city or state:** the same number and street is held as a possible match.
- **Accents and look-alike letters:** for matching only, accents are dropped (Peña is Pena) and Cyrillic and Greek letters that look Latin are read as Latin. The address is stored and shown as given. If the street or city still has a letter outside A to Z once accents are dropped, `warnings` says so and the deal asks a question.
- **Dates:** stuck and new are counted in US Eastern days.

## Tests

`pnpm test` starts a real Postgres 17 from npm (it cannot run as root), or uses `TEST_DATABASE_ADMIN_URL` if set. Other packages can use `startTestServer` from `@deal-pipeline/core/testing`.
