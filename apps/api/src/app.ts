import { person, PipelineError, type Actor, type ErrorCode, type Person, type Pipeline } from "@deal-pipeline/core";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { Identify } from "./access.ts";

type Env = { Variables: { person: Person; actor: Actor } };
const STATUS: Record<ErrorCode, 400 | 403 | 404 | 409> = {
  INVALID: 400, NOT_ALLOWED: 403, APPROVAL_REQUIRED: 403, NOT_SIGNED_IN: 403, NOT_FOUND: 404, STALE: 409, CONFLICT: 409, DUPLICATE_PROPERTY: 409,
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export interface AppOptions {
  pipeline: Pipeline;
  identify: Identify;
  /** The only origin allowed to make changes. */
  publicOrigin: string;
  /** Folder of built web files, relative to the working directory. Omit to serve the API alone. */
  webRoot?: string;
  logError?: (message: string) => void;
}

export function createApp({ pipeline, identify, publicOrigin, webRoot, logError = console.error }: AppOptions) {
  const app = new Hono<Env>();
  const refuse = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 500 | 503, code: string, message: string) =>
    c.req.path.startsWith("/api/") || c.req.method !== "GET" ? c.json({ error: { code, message } }, status) : c.text(message, status);

  app.use(async (c, next) => {
    await next();
    c.header("Content-Security-Policy", CSP);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    c.header("Cross-Origin-Resource-Policy", "same-origin");
    if (publicOrigin.startsWith("https:")) c.header("Strict-Transport-Security", "max-age=31536000");
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
  });

  app.onError((error, c) => {
    if (error instanceof PipelineError) return c.json({ error: { code: error.code, message: error.message, detail: error.detail } }, STATUS[error.code]);
    if (error instanceof HTTPException) return refuse(c, error.status === 413 ? 413 : 400, "INVALID", error.status === 413 ? "That is too large." : "The request could not be read.");
    // Name and message only: never request bodies, headers or query values.
    logError(`${c.req.method} ${c.req.path} failed: ${error.name}: ${error.message}`);
    return refuse(c, 500, "INTERNAL", "Something went wrong on the server. Nothing was saved.");
  });

  // The one route without sign-in. It says nothing about the data.
  app.get("/healthz", async (c) => {
    try { await pipeline.ping(); return c.json({ ok: true }); } catch { return c.json({ ok: false }, 503); }
  });

  // Everything below needs a verified token and a listed person, web files included.
  app.use(async (c, next) => {
    let email: string | null;
    try {
      email = await identify(c.req.raw.headers);
    } catch (error) {
      logError(`Sign-in check unavailable: ${error instanceof Error ? error.name : "unknown"}`);
      return refuse(c, 503, "SIGN_IN_UNAVAILABLE", "Sign-in could not be checked. Try again in a minute.");
    }
    if (!email) return refuse(c, 401, "SIGN_IN_REQUIRED", "Sign in to use the deal pipeline.");
    const found = await pipeline.findPerson(email);
    if (!found) return refuse(c, 403, "NOT_LISTED", "This email is not on the deal pipeline's list.");
    c.set("person", found);
    c.set("actor", person(found.email));
    return next();
  });

  // A change must come from our own pages: exact origin, JSON body. Browsers cannot forge either across sites.
  app.use(async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    const site = c.req.header("sec-fetch-site");
    if (c.req.header("origin") !== publicOrigin || (site !== undefined && site !== "same-origin"))
      return refuse(c, 403, "WRONG_ORIGIN", "This change did not come from the deal pipeline.");
    if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
      return refuse(c, 415, "INVALID", "Changes must be sent as JSON.");
    return next();
  });
  app.use(bodyLimit({ maxSize: 256 * 1024, onError: (c) => refuse(c, 413, "INVALID", "That is too large.") }));

  const body = async (c: Context): Promise<Record<string, unknown>> => {
    const value: unknown = await c.req.json().catch(() => null);
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new PipelineError("INVALID", "The request could not be read.");
    return value as Record<string, unknown>;
  };
  // Core validates every field; a cast here only satisfies the types.
  const input = async (c: Context, extra: Record<string, unknown> = {}) => ({ ...(await body(c)), ...extra }) as never;

  app.get("/api/me", (c) => c.json(c.var.person));
  app.get("/api/monday", async (c) => c.json(await pipeline.mondaySummary(c.var.actor)));
  app.get("/api/deals", async (c) => {
    const { text, stage, buyBox } = c.req.query();
    return c.json(await pipeline.searchDeals(c.var.actor, { ...(text ? { text } : {}), ...(stage ? { stage } : {}), ...(buyBox ? { buyBox } : {}), limit: 500 } as never));
  });
  app.post("/api/deals", async (c) => c.json(await pipeline.proposeDeal(c.var.actor, await input(c)), 201));
  app.get("/api/deals/:id", async (c) => c.json(await pipeline.getDeal(c.var.actor, c.req.param("id"))));
  app.get("/api/deals/:id/history", async (c) => {
    const before = c.req.query("before");
    return c.json(await pipeline.getHistory(c.var.actor, { dealId: c.req.param("id"), ...(before ? { before } : {}), limit: 50 }));
  });
  app.post("/api/deals/:id/facts", async (c) => c.json(await pipeline.updateFacts(c.var.actor, await input(c, { dealId: c.req.param("id") }))));
  app.post("/api/deals/:id/facts/:factId/keep", async (c) => c.json(await pipeline.keepFact(c.var.actor, await input(c, { dealId: c.req.param("id"), factId: c.req.param("factId") }))));
  app.post("/api/deals/:id/move", async (c) => c.json(await pipeline.moveDeal(c.var.actor, await input(c, { dealId: c.req.param("id") }))));
  app.post("/api/deals/:id/name", async (c) => c.json(await pipeline.renameDeal(c.var.actor, await input(c, { dealId: c.req.param("id") }))));
  app.post("/api/deals/:id/notes", async (c) => c.json(await pipeline.addNote(c.var.actor, await input(c, { dealId: c.req.param("id") })), 201));
  app.post("/api/deals/:id/questions", async (c) => c.json(await pipeline.addQuestion(c.var.actor, await input(c, { dealId: c.req.param("id") })), 201));
  app.post("/api/deals/:id/deadlines", async (c) => c.json(await pipeline.addDeadline(c.var.actor, await input(c, { dealId: c.req.param("id") })), 201));
  app.post("/api/questions/:id/answer", async (c) => c.json({ ok: true, ...(await pipeline.answerQuestion(c.var.actor, await input(c, { questionId: c.req.param("id") }))) }));
  app.post("/api/deadlines/:id/done", async (c) => { await pipeline.finishDeadline(c.var.actor, c.req.param("id")); return c.json({ ok: true }); });
  app.post("/api/requests/:id/decision", async (c) => c.json(await pipeline.decideRequest(c.var.actor, await input(c, { requestId: c.req.param("id") }))));
  app.get("/api/duplicates/:id", async (c) => c.json(await pipeline.getDuplicate(c.var.actor, c.req.param("id"))));
  app.post("/api/duplicates/:id/settle", async (c) => c.json(await pipeline.settleDuplicate(c.var.actor, await input(c, { holdId: c.req.param("id") }))));
  app.all("/api/*", (c) => refuse(c, 404, "NOT_FOUND", "Not found."));

  if (webRoot) {
    app.get("/assets/*", serveStatic({ root: webRoot, onFound: (_path, c) => { c.header("Cache-Control", "private, max-age=31536000, immutable"); } }));
    app.get("/assets/*", (c) => refuse(c, 404, "NOT_FOUND", "Not found."));
    app.get("*", serveStatic({ root: webRoot }));
    app.get("*", serveStatic({ root: webRoot, path: "index.html" }));
  }
  app.all("*", (c) => refuse(c, 404, "NOT_FOUND", "Not found."));
  return app;
}
