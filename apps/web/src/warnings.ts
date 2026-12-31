import { useSyncExternalStore } from "react";

/** What the server warned about after a save. Every save reports here (see send in api.ts), and one notice shows it. */
let shown: readonly string[] = [];
let carried = false;
const listeners = new Set<() => void>();
const set = (next: readonly string[]) => { shown = next; for (const tell of listeners) tell(); };

/** Adds a save's warnings to those still on screen. A later save without any does not take them away. */
export function report(answer: unknown): void {
  const found = (answer as { warnings?: unknown } | null)?.warnings;
  if (!Array.isArray(found)) return;
  const fresh = found.filter((w): w is string => typeof w === "string" && !shown.includes(w));
  if (fresh.length) set([...shown, ...new Set(fresh)]);
}
export const dismiss = () => set([]);
/** Call before a save opens another page, so its warnings are read there. */
export const carry = () => { carried = true; };
/** A new page has opened. Warnings from the last one go, unless they were carried. */
export function pageOpened(): void {
  if (!carried && shown.length) dismiss();
  carried = false;
}
export const current = () => shown;
export const useWarnings = () => useSyncExternalStore((tell) => { listeners.add(tell); return () => listeners.delete(tell); }, current);
