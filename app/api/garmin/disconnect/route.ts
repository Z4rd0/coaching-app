import { NextRequest, NextResponse } from "next/server";
import { verifyRequestAuth } from "@/lib/server-auth";
import { deleteGarminRegistration } from "@/lib/garmin";
import { getValidGarminAccessToken, removeGarminConnection } from "@/lib/garmin-tokens";

/**
 * POST /api/garmin/disconnect
 * Garmin requires that an in-app "disconnect" also deletes the user's
 * registration on their side, so data stops flowing — not just our copy.
 */
export async function POST(req: NextRequest) {
  const caller = await verifyRequestAuth(req);
  if (!caller) {
    return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
  }
  try {
    const token = await getValidGarminAccessToken(caller.uid);
    if (token) await deleteGarminRegistration(token);
  } catch (err) {
    // Still forget our copy: the athlete asked to disconnect. Garmin will also
    // stop once the tokens expire, and they can revoke from Garmin Connect.
    console.error("garmin deregistration failed:", err);
  }
  await removeGarminConnection(caller.uid);
  return NextResponse.json({ success: true });
}
