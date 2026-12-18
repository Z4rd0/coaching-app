import { NextRequest, NextResponse } from "next/server";
import { verifyRequestAuth } from "@/lib/server-auth";
import { coversNewConnection } from "@/lib/garmin-consent";
import { getGarminConsent } from "@/lib/garmin-tokens";
import { garminAuthUrl, garminConfigured, signGarminState } from "@/lib/garmin";

/** GET /api/garmin/auth — returns the Garmin consent URL for the caller. */
export async function GET(req: NextRequest) {
  const caller = await verifyRequestAuth(req);
  if (!caller) {
    return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
  }
  if (!garminConfigured()) {
    return NextResponse.json({ error: "Garmin non configurato" }, { status: 503 });
  }
  if (!coversNewConnection(await getGarminConsent(caller.uid))) {
    return NextResponse.json(
      { error: "Prima di collegare Garmin serve il tuo consenso.", code: "consent_required" },
      { status: 403 }
    );
  }
  return NextResponse.json({ url: garminAuthUrl(signGarminState(caller.uid)) });
}
