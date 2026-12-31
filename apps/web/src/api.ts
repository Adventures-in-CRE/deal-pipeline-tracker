import type * as Core from "@deal-pipeline/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { report } from "./warnings.ts";

/** Core's types as they arrive over JSON: dates become text. */
export type Json<T> = T extends Date ? string : T extends (infer U)[] ? Json<U>[] : T extends object ? { [K in keyof T]: Json<T[K]> } : T;
export type Deal = Json<Core.DealDetail>;
export type DealSummary = Json<Core.DealSummary>;
export type Monday = Json<Core.MondaySummary>;
export type Hold = Json<Core.DuplicateHold>;
export type StageRequest = Json<Core.StageRequest>;
export type HistoryEntry = Json<Core.HistoryEntry>;
export type Check = Core.BuyBoxCheck;
export type Fact = Json<Core.Fact>;
export type Person = Core.Person;
export type BuyBoxResult = Core.BuyBoxResult;

export class ApiError extends Error {
  readonly code: string;
  readonly detail: string | undefined;
  constructor(code: string, message: string, detail?: string) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    // An expired sign-in answers with a redirect to Cloudflare, which a background request cannot follow.
    res = await fetch(path, { ...init, redirect: "manual", signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new ApiError("OFFLINE", "Connection lost. Check the connection and try again.");
  }
  if (res.type === "opaqueredirect" || res.status === 401) throw new ApiError("SIGN_IN_REQUIRED", "Sign-in expired. Reload to sign in.");
  const body: unknown = await res.json().catch(() => null);
  if (res.ok) return body as T;
  const error = (body as { error?: { code: string; message: string; detail?: string } } | null)?.error;
  throw new ApiError(error?.code ?? "INTERNAL", error?.message ?? "Server error. Try again.", error?.detail);
}
export const read = <T,>(path: string) => call<T>(path);
/** Saves something. Any warnings that come back are shown by the notice at the top of the page. */
export async function send<T>(path: string, body: unknown = {}): Promise<T> {
  const answer = await call<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  report(answer);
  return answer;
}

/**
 * Settles a disagreement by keeping one figure. The server copies its value, basis, source and date,
 * and refuses if the figures are no longer the ones that were on screen.
 */
export const keepFigure = (deal: Pick<Deal, "id" | "facts">, chosen: Pick<Fact, "id" | "field">) =>
  send<Deal>(`/api/deals/${deal.id}/facts/${chosen.id}/keep`, { seenValues: { [chosen.field]: deal.facts[chosen.field] ?? null } });

/**
 * Sends a decision a person is making on a deal, after looking once more for notes. If one has been added that was not on
 * screen, nothing is sent: the page is refreshed to show it, and deciding again goes through.
 */
export async function sendDecision<T>(deal: Pick<Deal, "id" | "notes">, refresh: () => Promise<void>, path: string, body: unknown): Promise<T> {
  const latest = await read<Deal>(`/api/deals/${deal.id}`);
  if (latest.notes.some((n) => !deal.notes.some((seen) => seen.id === n.id))) {
    await refresh();
    throw new ApiError("NEW_NOTE", "A note was added while you were deciding.");
  }
  return send<T>(path, body);
}

const REFRESH_MS = 60_000;
/** Last good answer per address, so going back is instant while a fresh copy loads. */
const cache = new Map<string, { data: unknown; at: number }>();

export interface Resource<T> {
  data: T | undefined;
  error: ApiError | undefined;
  /** When the shown data was fetched. */
  at: number | undefined;
  refresh: () => Promise<void>;
}

/** Loads a resource and keeps it current: every minute, and whenever the window regains focus. */
export function useResource<T>(path: string): Resource<T> {
  const [state, setState] = useState<{ path: string; data?: T; at?: number; error?: ApiError }>(() => ({ path, ...(cache.get(path) as { data: T; at: number } | undefined) }));
  const current = useRef(path);
  current.current = path;

  const refresh = useCallback(async () => {
    try {
      const data = await read<T>(path);
      const at = Date.now();
      cache.set(path, { data, at });
      if (current.current === path) setState({ path, data, at });
    } catch (e) {
      const error = e instanceof ApiError ? e : new ApiError("INTERNAL", "Page error. Try again.");
      if (current.current === path) setState((s) => ({ ...(s.path === path ? s : { path, ...(cache.get(path) as { data: T; at: number } | undefined) }), error }));
    }
  }, [path]);

  useEffect(() => {
    void refresh();
    const tick = () => { if (document.visibilityState === "visible") void refresh(); };
    const timer = setInterval(tick, REFRESH_MS);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); window.removeEventListener("focus", tick); };
  }, [refresh]);

  const shown = state.path === path ? state : { path, ...(cache.get(path) as { data: T; at: number } | undefined) };
  return { data: shown.data as T | undefined, at: shown.at, error: "error" in shown ? shown.error : undefined, refresh };
}

/** After a new note stops a decision, how long before a tap counts as deciding again. A hurried second click is not a decision. */
export const PAUSE_MS = 1500;
/** Lets one change run at a time, and none during the pause after a new note. */
export class Gate {
  private running = false;
  private opensAt = 0;
  /** Runs the work, or returns false without running it when the gate is shut. */
  async pass(work: () => Promise<void>): Promise<ApiError | undefined | false> {
    if (this.running || Date.now() < this.opensAt) return false;
    this.running = true;
    try {
      await work();
      return undefined;
    } catch (e) {
      const error = e instanceof ApiError ? e : new ApiError("INTERNAL", "Error. Not saved.");
      if (error.code === "NEW_NOTE") this.opensAt = Date.now() + PAUSE_MS;
      return error;
    } finally { this.running = false; }
  }
}

/** Runs one change at a time and keeps its error next to the button that caused it. `paused` is true while a new note must be read. */
export function useAction<A extends unknown[]>(work: (...args: A) => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [gate] = useState(() => new Gate());
  const run = async (...args: A) => {
    const result = await gate.pass(async () => { setBusy(true); setError(undefined); await work(...args); });
    if (result === false) return;
    if (result?.code === "NEW_NOTE") { setPaused(true); setTimeout(() => setPaused(false), PAUSE_MS); }
    setError(result);
    setBusy(false);
  };
  return { run, busy, paused, error };
}
