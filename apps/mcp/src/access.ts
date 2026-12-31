import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { IncomingHttpHeaders } from "node:http";

/**
 * Who authorized the connection, for the operator's log only.
 * It never selects an actor, a role or a permission: every caller here is the agent.
 */
export interface Authorizer { kind: "person" | "service_token"; id: string }

export type Verdict = { ok: true; by: Authorizer } | { ok: false; reason: string };
/** Throws only when the signing keys cannot be fetched. */
export type Verify = (headers: IncomingHttpHeaders) => Promise<Verdict>;

/** Checks the assertion Cloudflare Access adds to every request, whether the client used OAuth or a service token. */
export function cloudflareAccess(options: { teamDomain: string; audience: string }): Verify {
  const keys: JWTVerifyGetKey = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", options.teamDomain), { timeoutDuration: 5000 });
  return async (headers) => {
    const assertion = headers["cf-access-jwt-assertion"];
    if (typeof assertion !== "string" || !assertion) return { ok: false, reason: "no_token" };
    try {
      const { payload } = await jwtVerify(assertion, keys, {
        issuer: options.teamDomain,
        audience: options.audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "iat"],
        clockTolerance: 5,
      });
      if (payload.type !== "app") return { ok: false, reason: "wrong_token_type" };
      if (typeof payload.email === "string" && payload.email) return { ok: true, by: { kind: "person", id: payload.email } };
      if (typeof payload.common_name === "string" && payload.common_name) return { ok: true, by: { kind: "service_token", id: payload.common_name } };
      return { ok: false, reason: "no_identity" };
    } catch (error) {
      const keysUnavailable = !(error instanceof errors.JOSEError) || error instanceof errors.JWKSTimeout || error.code === "ERR_JOSE_GENERIC";
      if (keysUnavailable) throw error;
      return { ok: false, reason: error.code };
    }
  };
}
