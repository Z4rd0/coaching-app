import { NextRequest, NextResponse } from "next/server";
import { verifyRequestAuth } from "@/lib/server-auth";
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
  return NextResponse.json({ url: garminAuthUrl(signGarminState(caller.uid)) });
}
