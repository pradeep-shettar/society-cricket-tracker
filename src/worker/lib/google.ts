import { createRemoteJWKSet, jwtVerify } from "jose";
import type { GoogleIdentity } from "../env";
import { ApiError } from "./errors";

// Google's public signing keys; jose caches them per Worker isolate.
const GOOGLE_KEYS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

/**
 * Verify a Google Identity Services ID token: signature, issuer, audience
 * (our client ID), expiry and a verified email address.
 */
export async function verifyGoogleIdToken(credential: string, clientId: string): Promise<GoogleIdentity> {
  if (!clientId || clientId.startsWith("REPLACE_")) {
    throw new ApiError(500, "not_configured", "GOOGLE_CLIENT_ID is not set for this deployment.");
  }
  let payload;
  try {
    ({ payload } = await jwtVerify(credential, GOOGLE_KEYS, {
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: clientId,
      algorithms: ["RS256"],
      clockTolerance: 30,
    }));
  } catch {
    throw new ApiError(401, "invalid_token", "Google sign-in could not be verified. Please try again.");
  }
  if (typeof payload.email !== "string" || payload.email_verified !== true || typeof payload.sub !== "string") {
    throw new ApiError(401, "unverified_email", "Your Google account's email address is not verified.");
  }
  return {
    sub: payload.sub,
    email: payload.email.trim().toLowerCase(),
    name: typeof payload.name === "string" ? payload.name.slice(0, 80) : undefined,
  };
}
