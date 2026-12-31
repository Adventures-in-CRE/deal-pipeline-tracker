import type { Pipeline } from "@deal-pipeline/core";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, type AuthInfo } from "@modelcontextprotocol/server";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Authorizer, Verify } from "./access.ts";
import { buildMcpServer } from "./tools.ts";

/** Room for the largest valid deal, with its notes, several times over. */
export const MAX_BODY_BYTES = 256 * 1024;

export type Log = (entry: Record<string, unknown>) => void;
export interface AppOptions {
  pipeline: Pipeline;
  verify: Verify;
  publicOrigin: string;
  allowedOrigins: string[];
  log: Log;
}

class BodyTooLarge extends Error {}

async function readBody(req: IncomingMessage): Promise<string> {
  if (Number(req.headers["content-length"] ?? 0) > MAX_BODY_BYTES) throw new BodyTooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  // Stopping early must not destroy the connection: the refusal still has to be sent on it.
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const DISCARD_BYTES = 4 * 1024 * 1024, DISCARD_MS = 2000;
/** Reads and throws away what a refused client is still sending, within limits. */
function discardRest(req: IncomingMessage): Promise<void> {
  return new Promise((resolve) => {
    if (req.complete || req.destroyed) return resolve();
    let left = DISCARD_BYTES;
    const timer = setTimeout(resolve, DISCARD_MS);
    const done = () => { clearTimeout(timer); resolve(); };
    req.on("data", (chunk: Buffer) => { if ((left -= chunk.length) <= 0) done(); }).once("end", done).once("close", done).once("error", done);
  });
}

export function createHttpServer({ pipeline, verify, publicOrigin, allowedOrigins, log }: AppOptions): { server: Server; close: () => Promise<void> } {
  const host = new URL(publicOrigin).host;
  const reportError = (error: Error) => log({ event: "mcp_error", error: error.name, message: error.message });
  // Stateless: every request gets a fresh server, so nothing carries over from one caller to the next.
  const handler = createMcpHandler(
    ({ authInfo }) => buildMcpServer(pipeline, log, authInfo?.extra?.by as Authorizer | undefined),
    { onerror: reportError, maxRequestBodySize: MAX_BODY_BYTES, maxSubscriptions: 16 },
  );
  const serveMcp = toNodeHandler(handler, { onerror: reportError, maxRequestBodySize: MAX_BODY_BYTES });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    const reply = async (status: number, body: object) => {
      const text = JSON.stringify(body);
      const headers = { "content-type": "application/json", "content-length": Buffer.byteLength(text) };
      if (req.complete) return void res.writeHead(status, headers).end(text);
      // Closing with part of the body unread resets the connection, and the client can lose this answer.
      // So send all of it, take in the rest of the body, and only then close.
      res.writeHead(status, { ...headers, connection: "close" }).write(text);
      await discardRest(req);
      res.end();
    };
    const refuse = (status: number, message: string, id: null = null) => reply(status, { jsonrpc: "2.0", error: { code: -32000, message }, id });

    const path = req.url?.split("?")[0];
    if (path === "/healthz" && req.method === "GET") {
      const ok = await pipeline.ping().then(() => true, () => false);
      return reply(ok ? 200 : 503, { ok });
    }
    if (path !== "/mcp") return reply(404, { error: "Not found." });

    const deny = (status: number, reason: string, message: string) => {
      log({ event: "refused", status, reason });
      return refuse(status, message);
    };
    if (req.headers.host?.toLowerCase() !== host) return deny(403, "host", "Refused.");
    if (req.headers.origin !== undefined && !allowedOrigins.includes(req.headers.origin)) return deny(403, "origin", "Refused.");

    let verdict;
    try {
      verdict = await verify(req.headers);
    } catch (error) {
      reportError(error as Error);
      return deny(503, "keys_unavailable", "Sign-in cannot be checked right now. Try again shortly.");
    }
    if (!verdict.ok) return deny(401, verdict.reason, "Sign in to use this server.");

    let body: unknown;
    if (req.method === "POST") {
      let text: string;
      try {
        text = await readBody(req);
      } catch (error) {
        if (error instanceof BodyTooLarge) return deny(413, "too_large", "The request is too large.");
        throw error;
      }
      try {
        body = JSON.parse(text);
      } catch {
        return deny(400, "not_json", "The request is not valid JSON.");
      }
      // One small request must not be able to start thousands of calls.
      if (Array.isArray(body)) return deny(400, "batch", "Send one message per request.");
    }
    const auth: AuthInfo = { token: "", clientId: verdict.by.id, scopes: [], extra: { by: verdict.by } };
    await serveMcp(Object.assign(req, { auth }), res, body);
  }

  const server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000, maxHeaderSize: 32 * 1024 }, (req, res) => {
    handle(req, res).catch((error: Error) => {
      reportError(error);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json", connection: "close" });
      res.end();
    });
  });
  return {
    server,
    close: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      await handler.close();
      server.closeIdleConnections();
      await closed;
    },
  };
}
