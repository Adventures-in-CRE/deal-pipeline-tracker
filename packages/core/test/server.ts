import type { TestProject } from "vitest/node";
import { startTestServer, type TestServer } from "../src/testing.ts";

type Urls = Awaited<ReturnType<TestServer["createDatabase"]>>;
declare module "vitest" {
  export interface ProvidedContext { databases: Urls[] }
}

/** One Postgres for the run, and one migrated database per test file. */
export default async function setup(project: TestProject) {
  const server = await startTestServer();
  const databases: Urls[] = [];
  for (let i = 0; i < 6; i++) databases.push(await server.createDatabase());
  project.provide("databases", databases);
  return () => server.stop();
}
