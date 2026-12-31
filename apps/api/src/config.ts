export interface Config {
  host: string;
  port: number;
  databaseUrl: string;
  publicOrigin: string;
  accessTeamDomain: string;
  accessAudience: string;
}

/** Reads the production configuration. Refuses to start on anything missing or suspicious. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const problems: string[] = [];
  const need = (name: string) => {
    const value = env[name]?.trim();
    if (!value) problems.push(`${name} is missing.`);
    return value ?? "";
  };
  const httpsOrigin = (name: string) => {
    const value = need(name);
    if (value && !(URL.canParse(value) && new URL(value).protocol === "https:" && new URL(value).origin === value))
      problems.push(`${name} must be an https origin with no path or trailing slash.`);
    return value;
  };
  if (Object.keys(env).some((name) => name.startsWith("DEV_SIGN_IN"))) problems.push("A development sign-in setting is present. Remove it.");
  const config: Config = {
    host: env.HOST?.trim() || "127.0.0.1",
    port: Number(env.PORT ?? 3000),
    databaseUrl: need("DATABASE_URL"),
    publicOrigin: httpsOrigin("PUBLIC_ORIGIN"),
    accessTeamDomain: httpsOrigin("CF_ACCESS_TEAM_DOMAIN"),
    accessAudience: need("CF_ACCESS_AUD"),
  };
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) problems.push("PORT is not valid.");
  if (env.DATABASE_URL_OWNER || env.DATABASE_URL_AGENT) problems.push("This process may hold only its own database credential.");
  if (problems.length) throw new Error(`Cannot start: ${problems.join(" ")}`);
  return config;
}
