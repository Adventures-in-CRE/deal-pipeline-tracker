import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { migrate } from "./migrate.ts";

/** A real, throwaway Postgres 17 for tests and local development. Never used in production. */
export interface TestServer {
  adminUrl: string;
  /** Creates an empty migrated database and returns a URL for each role. */
  createDatabase(): Promise<{ name: string; admin: string; owner: string; human: string; agent: string }>;
  stop(): Promise<void>;
}

const ROLES = ["pipeline_owner", "app_human", "app_agent"] as const;
const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
    const { port } = s.address() as { port: number };
    s.close(() => resolve(port));
  });
});

export async function startTestServer(options: { directory?: string; port?: number } = {}): Promise<TestServer> {
  let adminUrl = process.env.TEST_DATABASE_ADMIN_URL;
  let stop = async () => {};
  if (!adminUrl) {
    const { default: EmbeddedPostgres } = await import("embedded-postgres");
    const directory = options.directory ?? (await mkdtemp(join(tmpdir(), "deal-pipeline-pg-")));
    const port = options.port ?? (await freePort());
    const password = randomBytes(18).toString("hex");
    const server = new EmbeddedPostgres({
      databaseDir: join(directory, "data"), port, user: "postgres", password,
      // This file removes the data itself, with retries: Windows can hold files briefly after Postgres exits.
      persistent: true,
      initdbFlags: ["--encoding=UTF8", "--locale=C"],
      // Speed only: this data is disposable. Locking and constraints behave as in production.
      postgresFlags: ["-c", "listen_addresses=127.0.0.1", "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"],
      onLog: () => {}, onError: () => {},
    });
    await server.initialise();
    await server.start();
    adminUrl = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    stop = async () => { await server.stop(); if (!options.directory) await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(() => {}); };
  }
  // Derived, not random: several test packages may share one server and must agree on the passwords.
  const passwords = Object.fromEntries(ROLES.map((r) => [r, createHash("sha256").update(`${r} ${adminUrl}`).digest("hex")])) as Record<(typeof ROLES)[number], string>;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query("select pg_advisory_lock(hashtextextended('deal-pipeline-test-roles', 0))");
  for (const role of ROLES) {
    await admin.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${role}') then create role ${role}; end if; end $$`);
    await admin.query(`alter role ${role} login nosuperuser nocreatedb nocreaterole password '${passwords[role]}'`);
  }
  await admin.end();
  const url = (user: string, password: string, name: string) => {
    const u = new URL(adminUrl);
    u.username = user; u.password = password; u.pathname = `/${name}`;
    return u.toString();
  };
  return {
    adminUrl,
    stop,
    async createDatabase() {
      const name = `t_${randomBytes(8).toString("hex")}`;
      const db = new pg.Client({ connectionString: adminUrl });
      await db.connect();
      await db.query(`create database ${name} owner pipeline_owner`);
      await db.end();
      const parsed = new URL(adminUrl);
      const urls = {
        name, admin: url(decodeURIComponent(parsed.username), decodeURIComponent(parsed.password), name),
        owner: url("pipeline_owner", passwords.pipeline_owner, name), human: url("app_human", passwords.app_human, name), agent: url("app_agent", passwords.app_agent, name),
      };
      await migrate(urls.owner);
      return urls;
    },
  };
}
