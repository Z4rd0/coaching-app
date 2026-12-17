import { NextRequest, NextResponse } from "next/server";
import { processPendingActivities } from "@/lib/garmin-activity-sync";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * GET /api/garmin/activities/process — daily sweep (Vercel Cron, see
 * vercel.json). Retries Garmin activities whose processing after the webhook
 * did not finish (function killed, Firestore error). Vercel Cron sends
 * `Authorization: Bearer $CRON_SECRET`; without that env var the route is off.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET non configurato" }, { status: 503 });
  if (req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
  }
  try {
    return NextResponse.json({ processed: await processPendingActivities() });
  } catch (err) {
    console.error("garmin activities sweep failed:", err);
    return NextResponse.json({ error: "Errore interno" }, { status: 500 });
  }
}
