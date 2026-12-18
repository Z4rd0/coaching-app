import { NextRequest, NextResponse } from "next/server";
import { verifyRequestAuth } from "@/lib/server-auth";
import { getGarminConnection, getGarminConsent } from "@/lib/garmin-tokens";
import { isAiAllowed } from "@/lib/garmin-consent";

/** GET /api/garmin/status — whether the caller is connected, without tokens. */
export async function GET(req: NextRequest) {
  const caller = await verifyRequestAuth(req);
  if (!caller) {
    return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
  }
  const conn = await getGarminConnection(caller.uid);
  if (!conn) return NextResponse.json({ connected: false });
  return NextResponse.json({
    connected: true,
    aiAllowed: isAiAllowed(await getGarminConsent(caller.uid)),
    permissions: conn.permissions ?? [],
    // Past this date the athlete has to connect again.
    expired: Date.now() >= conn.refreshExpiresAt,
  });
}
