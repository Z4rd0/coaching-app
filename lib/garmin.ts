/**
 * Garmin Connect Developer Program — OAuth2 PKCE + partner-gateway helpers.
 * SERVER-ONLY: uses GARMIN_CLIENT_SECRET.
 *
 * Starter access: push-only delivery, max 1,000 connected users, no history.
 * The token exchange and refresh MUST run on the server (Garmin has no
 * secretless/public-client flow).
 *
 * PKCE without storage: the code_verifier is derived from the signed `state`
 * with an HMAC keyed by a server secret. The callback receives the same state
 * back, recomputes the verifier and sends it with the code. Nobody without the
 * server secret can compute it, and we don't have to persist anything (cookie
 * or Firestore) between /auth and /callback.
 */
import crypto from "crypto";
import { signState, verifyState } from "./oauth-state";

const AUTH_URL = "https://connect.garmin.com/oauth2Confirm";
const TOKEN_URL = "https://diauth.garmin.com/di-oauth2-service/oauth/token";
export const GARMIN_API_BASE = "https://apis.garmin.com";

/** Refresh this long before the real expiry (Garmin recommends ≥ 600 s). */
const EXPIRY_MARGIN_MS = 10 * 60 * 1000;

export function garminConfigured(): boolean {
  return !!(
    process.env.GARMIN_CLIENT_ID &&
    process.env.GARMIN_CLIENT_SECRET &&
    (process.env.GARMIN_REDIRECT_URI || process.env.NEXT_PUBLIC_APP_URL)
  );
}

// ─── State + PKCE ─────────────────────────────────────────────────────────────

/** Dedicated secret if set, otherwise derived from the client secret so that a
 *  missing env var doesn't block the flow. Domain-separated either way. */
function stateSecret(): string {
  if (process.env.GARMIN_STATE_SECRET) return process.env.GARMIN_STATE_SECRET;
  return crypto
    .createHmac("sha256", process.env.GARMIN_CLIENT_SECRET!)
    .update("garmin-oauth-state")
    .digest("hex");
}

export const signGarminState = (uid: string) => signState(uid, stateSecret());
export const verifyGarminState = (state: string) => verifyState(state, stateSecret());

/** 43-char base64url string: within PKCE's 43–128 range and charset. */
export function garminCodeVerifier(state: string): string {
  return crypto.createHmac("sha256", stateSecret()).update(`pkce|${state}`).digest("base64url");
}

/** RFC 7636 S256: base64url(sha256(verifier)). */
export function pkceChallenge(verifier: string): string {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

// ─── OAuth ────────────────────────────────────────────────────────────────────

/** Must match the redirect URL registered in the Garmin Developer Portal. */
export const garminRedirectUri = () =>
  process.env.GARMIN_REDIRECT_URI ?? `${process.env.NEXT_PUBLIC_APP_URL}/api/garmin/callback`;

export function garminAuthUrl(state: string): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: process.env.GARMIN_CLIENT_ID!,
    code_challenge: pkceChallenge(garminCodeVerifier(state)),
    code_challenge_method: "S256",
    redirect_uri: garminRedirectUri(),
    state,
  });
  return `${AUTH_URL}?${params}`;
}

export interface GarminTokens {
  accessToken: string;
  refreshToken: string;
  /** Unix ms, already reduced by EXPIRY_MARGIN_MS. */
  expiresAt: number;
  /** Unix ms. Refresh tokens last ~3 months and rotate on every refresh. */
  refreshExpiresAt: number;
}

async function tokenRequest(body: Record<string, string>): Promise<GarminTokens> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GARMIN_CLIENT_ID!,
      client_secret: process.env.GARMIN_CLIENT_SECRET!,
      ...body,
    }).toString(),
  });
  if (!res.ok) {
    throw new Error(`Garmin token request failed: ${res.status} ${await res.text()}`);
  }
  return parseTokenResponse(await res.json());
}

/** Pure, unit-tested: Garmin's token JSON → what we store. */
export function parseTokenResponse(data: Record<string, unknown>, now = Date.now()): GarminTokens {
  const accessToken = data.access_token;
  const refreshToken = data.refresh_token;
  if (typeof accessToken !== "string" || typeof refreshToken !== "string") {
    throw new Error("Garmin token response missing access_token/refresh_token");
  }
  const expiresIn = Number(data.expires_in) || 86_400;
  const refreshExpiresIn = Number(data.refresh_token_expires_in) || 7_776_000;
  return {
    accessToken,
    refreshToken,
    expiresAt: now + expiresIn * 1000 - EXPIRY_MARGIN_MS,
    refreshExpiresAt: now + refreshExpiresIn * 1000,
  };
}

export const exchangeGarminCode = (code: string, state: string) =>
  tokenRequest({
    grant_type: "authorization_code",
    code,
    code_verifier: garminCodeVerifier(state),
    redirect_uri: garminRedirectUri(),
  });

export const refreshGarminToken = (refreshToken: string) =>
  tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });

// ─── Partner gateway (user endpoints) ─────────────────────────────────────────

export async function garminApi(
  accessToken: string,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  return fetch(`${GARMIN_API_BASE}${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${accessToken}` },
  });
}

/** Stable per Garmin account; it's the key that webhooks carry. */
export async function fetchGarminUserId(accessToken: string): Promise<string> {
  const res = await garminApi(accessToken, "/partner-gateway/rest/user/id");
  if (!res.ok) throw new Error(`Garmin user id failed: ${res.status}`);
  const data = (await res.json()) as { userId?: string };
  if (!data.userId) throw new Error("Garmin user id missing");
  return data.userId;
}

/** e.g. ["ACTIVITY_EXPORT", "WORKOUT_IMPORT"] — the user may grant fewer than we asked. */
export async function fetchGarminPermissions(accessToken: string): Promise<string[]> {
  const res = await garminApi(accessToken, "/partner-gateway/rest/user/permissions");
  if (!res.ok) throw new Error(`Garmin permissions failed: ${res.status}`);
  const data = (await res.json()) as { permissions?: unknown };
  return Array.isArray(data.permissions)
    ? data.permissions.filter((p): p is string => typeof p === "string")
    : [];
}

/** Required by Garmin whenever our app offers its own "disconnect". */
export async function deleteGarminRegistration(accessToken: string): Promise<void> {
  const res = await garminApi(accessToken, "/partner-gateway/rest/user/registration", {
    method: "DELETE",
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Garmin delete registration failed: ${res.status}`);
  }
}

/**
 * Garmin's notifications carry our client id in the `garmin-client-id` header.
 * A different id means the call isn't for us. A missing header is tolerated
 * (the docs only show it in an example) but logged, so we notice if real
 * pushes never send it and can tighten this to "required".
 */
export function isGarminWebhookForUs(headers: Headers): boolean {
  const id = headers.get("garmin-client-id");
  if (!id) {
    console.warn("garmin webhook without garmin-client-id header");
    return true;
  }
  return id === process.env.GARMIN_CLIENT_ID;
}
