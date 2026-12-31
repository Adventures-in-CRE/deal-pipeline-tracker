import { migrate } from "../migrate.ts";

const url = process.env.DATABASE_URL_OWNER;
if (!url) {
  console.error("Set DATABASE_URL_OWNER.");
  process.exit(1);
}
try {
  const applied = await migrate(url, console.log);
  console.log(applied.length ? `${applied.length} migration(s) applied.` : "Already up to date.");
} catch (error) {
  console.error(`Migration failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exit(1);
}
