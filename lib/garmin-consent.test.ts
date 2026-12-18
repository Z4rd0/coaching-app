import { describe, expect, it } from "vitest";
import { isAiAllowed, GARMIN_CONSENT_VERSION, coversNewConnection, garminConsentText, isConsentActive } from "@/lib/garmin-consent";

describe("garmin consent", () => {
  const given = { version: GARMIN_CONSENT_VERSION, acceptedAt: 1 };

  it("is active until withdrawn", () => {
    expect(isConsentActive(null)).toBe(false);
    expect(isConsentActive(given)).toBe(true);
    expect(isConsentActive({ ...given, withdrawnAt: null })).toBe(true);
    expect(isConsentActive({ ...given, withdrawnAt: 2 })).toBe(false);
  });

  it("asks again at connection when the text changed, without stopping the current one", () => {
    const old = { ...given, version: "2020-01-01" };
    expect(isConsentActive(old)).toBe(true);
    expect(coversNewConnection(old)).toBe(false);
    expect(coversNewConnection(given)).toBe(true);
    expect(coversNewConnection({ ...given, withdrawnAt: 2 })).toBe(false);
  });

  it("keeps AI off unless accepted on its own", () => {
    expect(isAiAllowed(null)).toBe(false);
    expect(isAiAllowed(given)).toBe(false);
    expect(isAiAllowed({ ...given, ai: { version: "v", acceptedAt: 1 } })).toBe(true);
    expect(isAiAllowed({ ...given, ai: { version: "v", acceptedAt: 1, withdrawnAt: 2 } })).toBe(false);
  });

  it("tells athletes, and only them, that the coach sees the data", () => {
    const all = (self: boolean) => JSON.stringify(garminConsentText(self));
    expect(all(false)).toContain("visibili al mio coach");
    expect(all(true)).not.toContain("coach");
  });
});
