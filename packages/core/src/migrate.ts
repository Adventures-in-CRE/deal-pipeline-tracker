import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

const FOLDER = new URL("../migrations/", import.meta.url);

/** Applies new migrations as the owner role. Safe to rerun; refuses if an applied file was edited. */
export async function migrate(connectionString: string, log: (line: string) => void = () => {}): Promise<string[]> {
  const db = new pg.Client({ connectionString });
  await db.connect();
  const applied: string[] = [];
  try {
    await db.query("select pg_advisory_lock(hashtextextended('deal-pipeline-migrate', 0))");
    await db.query(`create schema if not exists app;
      create table if not exists app.schema_migrations (name text primary key, checksum text not null, applied_at timestamptz not null default now())`);
    const done = new Map((await db.query<{ name: string; checksum: string }>("select name, checksum from app.schema_migrations")).rows.map((r) => [r.name, r.checksum]));
    for (const name of (await readdir(FOLDER)).filter((f) => f.endsWith(".sql")).sort()) {
      const sql = (await readFile(new URL(name, FOLDER), "utf8")).replaceAll("\r\n", "\n");
      const checksum = createHash("sha256").update(sql).digest("hex");
      if (done.has(name)) {
        if (done.get(name) !== checksum) throw new Error(`Migration ${name} was changed after it was applied. Add a new migration instead.`);
        continue;
      }
      await db.query("begin");
      try {
        await db.query(sql);
        await db.query("insert into app.schema_migrations (name, checksum) values ($1, $2)", [name, checksum]);
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
      applied.push(name);
      log(`Applied ${name}`);
    }
  } finally {
    await db.end();
  }
  return applied;
}
