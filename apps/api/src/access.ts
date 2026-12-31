import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";

/** Returns the verified email, or null when the request carries no acceptable token. Throws only if keys cannot be fetched. */
export type Identify = (headers: Headers) => Promise<string | null>;

/**
 * Cloudflare Access sign-in. Only the signed token counts: signature, issuer, audience, expiry and type are all checked.
 * The plain Cf-Access-Authenticated-User-Email header is never read.
 */
export function cloudflareAccess(options: { teamDomain: string; audience: string; keys?: JWTVerifyGetKey }): Identify {
  const keys = options.keys ?? createRemoteJWKSet(new URL("/cdn-cgi/access/certs", options.teamDomain), { timeoutDuration: 5000 });
  return async (headers) => {
    const token = headers.get("cf-access-jwt-assertion");
    if (!token) return null;
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer: options.teamDomain,
        audience: options.audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "iat", "email"],
        clockTolerance: 5,
      });
      // Only a sign-in to an application counts, not Cloudflare's team-wide session token.
      if (payload.type !== "app") return null;
      // Service tokens have no email, so they can never be a person.
      return typeof payload.email === "string" && payload.email ? payload.email : null;
    } catch (error) {
      if (error instanceof errors.JWKSTimeout || !(error instanceof errors.JOSEError) || error.code === "ERR_JOSE_GENERIC") throw error;
      return null;
    }
  };
}
