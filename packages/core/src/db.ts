import pg from "pg";
import { fromDatabase, PipelineError } from "./errors.ts";
import { cleanLines } from "./text.ts";
import type { Actor } from "./types.ts";

export type Tx = pg.PoolClient;
const DATE_OID = 1082;
const TEXT_OID = 25;
const JSONB_OID = 3802;
/**
 * Text stored before hidden characters were refused is cleaned as it is read, history included, so nobody is shown
 * something other than what it contains. Nothing stored is rewritten.
 */
const PARSERS: Record<number, (value: string) => unknown> = {
  // Calendar dates stay as YYYY-MM-DD text; a JavaScript Date would shift them by time zone.
  [DATE_OID]: (v) => v,
  [TEXT_OID]: cleanLines,
  [JSONB_OID]: (v) => JSON.parse(v, (_key, x: unknown) => (typeof x === "string" ? cleanLines(x) : x)),
};

export interface PipelineOptions {
  /** Must log in as app_human (web API) or app_agent (MCP server). */
  connectionString: string;
  poolSize?: number;
}

export class Database {
  readonly pool: pg.Pool;
  constructor(options: PipelineOptions) {
    this.pool = new pg.Pool({
      connectionString: options.connectionString,
      max: options.poolSize ?? 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 15_000,
      idle_in_transaction_session_timeout: 15_000,
      application_name: "deal-pipeline",
      types: { getTypeParser: ((oid: number, format?: "text" | "binary") =>
        PARSERS[oid] ?? pg.types.getTypeParser(oid, format as "text")) as typeof pg.types.getTypeParser },
    });
    // Without a listener, a dropped idle connection would end the process.
    this.pool.on("error", () => {});
  }

  read<T>(actor: Actor, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#run(actor, "begin isolation level repeatable read read only", work);
  }
  write<T>(actor: Actor, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#run(actor, "begin", work);
  }

  async #run<T>(actor: Actor, begin: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    const tx = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await tx.query(begin);
      // Local to this transaction, so a pooled connection never carries one person's identity to the next caller.
      await tx.query("select set_config('app.actor_email', $1, true)", [actor.type === "person" ? actor.email : ""]);
      if (actor.type === "system") await tx.query("select set_config('app.system_task', $1, true)", [actor.task]);
      const { rows } = await tx.query<{ actor_type: string }>("select actor_type from app.current_actor()");
      if (rows[0]?.actor_type !== actor.type)
        throw new PipelineError("NOT_ALLOWED", "This connection cannot act for that caller.");
      const result = await work(tx);
      await tx.query("commit");
      return result;
    } catch (error) {
      await tx.query("rollback").catch((e: Error) => { broken = e; });
      throw fromDatabase(error);
    } finally {
      tx.release(broken);
    }
  }
}
