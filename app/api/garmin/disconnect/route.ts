import { NextRequest, NextResponse } from "next/server";
import { verifyRequestAuth } from "@/lib/server-auth";
import { disconnectGarmin } from "@/lib/garmin-disconnect";

/** POST /api/garmin/disconnect */
export async function POST(req: NextRequest) {
  const caller = await verifyRequestAuth(req);
  if (!caller) {
    return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
  }
  await disconnectGarmin(caller.uid);
  return NextResponse.json({ success: true });
}
