export interface Config {
  host: string;
  port: number;
  databaseUrl: string;
  /** The address clients use. Its host is the only one accepted in the Host header. */
  publicOrigin: string;
  /** Browser origins that may call. Clients that are not browsers send no Origin and are unaffected. */
  allowedOrigins: string[];
  accessTeamDomain: string;
  accessAudience: string;
}

/** Reads the settings. Refuses to start on anything missing or suspicious. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const problems: string[] = [];
  const need = (name: string) => {
    const value = env[name]?.trim();
    if (!value) problems.push(`${name} is missing.`);
    return value ?? "";
  };
  const isOrigin = (value: string) => URL.canParse(value) && new URL(value).origin === value && new URL(value).protocol === "https:";
  const needOrigin = (name: string) => {
    const value = need(name);
    if (value && !isOrigin(value)) problems.push(`${name} must be an https origin with no path or trailing slash.`);
    return value;
  };
  if (Object.keys(env).some((name) => /^(TEST|DEV)_SIGN_IN/.test(name))) problems.push("A test sign-in setting is present. Remove it.");

  const publicOrigin = needOrigin("PUBLIC_ORIGIN");
  const accessTeamDomain = needOrigin("CF_ACCESS_TEAM_DOMAIN");
  const accessAudience = need("CF_ACCESS_AUD");
  const extraOrigins = (env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
  if (extraOrigins.some((o) => !isOrigin(o))) problems.push("ALLOWED_ORIGINS must list https origins, separated by commas.");

  const databaseUrl = need("DATABASE_URL");
  if (databaseUrl && !(URL.canParse(databaseUrl) && new URL(databaseUrl).username === "app_agent"))
    problems.push("DATABASE_URL must log in as app_agent.");
  if (Object.keys(env).some((name) => name.startsWith("DATABASE_URL_"))) problems.push("This process may hold only its own database credential.");

  const port = Number(env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push("PORT is not valid.");

  if (problems.length) throw new Error(`Cannot start: ${problems.join(" ")}`);
  return { host: env.HOST?.trim() || "127.0.0.1", port, databaseUrl, publicOrigin, allowedOrigins: [publicOrigin, ...extraOrigins], accessTeamDomain, accessAudience };
}
