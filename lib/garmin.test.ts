import { describe, it, expect, beforeEach } from "vitest";
import {
  garminAuthUrl,
  garminCodeVerifier,
  parseTokenResponse,
  pkceChallenge,
  signGarminState,
  verifyGarminState,
} from "@/lib/garmin";

beforeEach(() => {
  process.env.GARMIN_CLIENT_ID = "client-id";
  process.env.GARMIN_CLIENT_SECRET = "client-secret";
  process.env.NEXT_PUBLIC_APP_URL = "https://example.test";
  delete process.env.GARMIN_STATE_SECRET;
  delete process.env.GARMIN_REDIRECT_URI;
});

describe("PKCE", () => {
  it("matches the RFC 7636 S256 example", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
  });

  it("derives a valid, deterministic verifier per state", () => {
    const v = garminCodeVerifier("state-a");
    expect(v).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(garminCodeVerifier("state-a")).toBe(v);
    expect(garminCodeVerifier("state-b")).not.toBe(v);
  });

  it("changes the verifier when the server secret changes", () => {
    const v = garminCodeVerifier("state-a");
    process.env.GARMIN_CLIENT_SECRET = "other-secret";
    expect(garminCodeVerifier("state-a")).not.toBe(v);
  });
});

describe("state", () => {
  it("round-trips the uid", () => {
    expect(verifyGarminState(signGarminState("uid-1"))).toBe("uid-1");
  });
});

describe("garminAuthUrl", () => {
  it("carries the challenge of the verifier the callback will send", () => {
    const state = signGarminState("uid-1");
    const url = new URL(garminAuthUrl(state));
    expect(url.origin + url.pathname).toBe("https://connect.garmin.com/oauth2Confirm");
    expect(url.searchParams.get("client_id")).toBe("client-id");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(pkceChallenge(garminCodeVerifier(state)));
    expect(url.searchParams.get("redirect_uri")).toBe("https://example.test/api/garmin/callback");
    expect(url.searchParams.get("state")).toBe(state);
  });

  it("prefers GARMIN_REDIRECT_URI when set", () => {
    process.env.GARMIN_REDIRECT_URI = "https://prod.test/api/garmin/callback";
    const url = new URL(garminAuthUrl(signGarminState("uid-1")));
    expect(url.searchParams.get("redirect_uri")).toBe("https://prod.test/api/garmin/callback");
  });
});

describe("parseTokenResponse", () => {
  it("converts lifetimes and keeps a 10-minute safety margin", () => {
    const now = 1_000_000;
    const t = parseTokenResponse(
      { access_token: "a", refresh_token: "r", expires_in: 86400, refresh_token_expires_in: 7775998 },
      now
    );
    expect(t.accessToken).toBe("a");
    expect(t.refreshToken).toBe("r");
    expect(t.expiresAt).toBe(now + 86400_000 - 600_000);
    expect(t.refreshExpiresAt).toBe(now + 7775998_000);
  });

  it("rejects a response without tokens", () => {
    expect(() => parseTokenResponse({ expires_in: 1 })).toThrow();
  });
});
