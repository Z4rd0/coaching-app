/**
 * Server-to-server authentication: coaching-mcp has no Firebase ID token, so it
 * proves itself with a secret known only to the two servers.
 */
import { createHash, timingSafeEqual } from "node:crypto";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** "off" when this server has no secret configured: nobody gets in. */
export function checkInternalSecret(authorization: string | null): "ok" | "off" | "denied" {
  const secret = process.env.MCP_SHARED_SECRET;
  if (!secret) return "off";
  // Hashing gives equal lengths, which timingSafeEqual requires.
  return timingSafeEqual(digest(authorization ?? ""), digest(`Bearer ${secret}`)) ? "ok" : "denied";
}
