import { NextRequest, NextResponse } from "next/server";
import { isGarminWebhookForUs } from "@/lib/garmin";
import { removeGarminConnectionByGarminUser } from "@/lib/garmin-tokens";

/**
 * POST /api/garmin/webhook/deregistration
 * Garmin tells us a user disconnected (from Garmin Connect, or after our
 * DELETE /registration). Body: { deregistrations: [{ userId }] }.
 * Always answer 200 quickly: any other status makes Garmin retry hourly.
 */
export async function POST(req: NextRequest) {
  if (!isGarminWebhookForUs(req.headers)) {
    return NextResponse.json({ error: "Unknown client" }, { status: 403 });
  }
  try {
    const body = (await req.json()) as { deregistrations?: { userId?: string }[] };
    for (const d of body.deregistrations ?? []) {
      if (d.userId) await removeGarminConnectionByGarminUser(d.userId);
    }
  } catch (err) {
    console.error("garmin deregistration webhook error:", err);
  }
  return new NextResponse(null, { status: 200 });
}
