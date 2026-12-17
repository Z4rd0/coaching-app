import { NextRequest, NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import { isGarminWebhookForUs } from "@/lib/garmin";
import { extractPushedActivities } from "@/lib/garmin-activity";
import { processInboxItems, saveActivityPush } from "@/lib/garmin-activity-sync";

/** Room for the processing that runs after the response (waitUntil). */
export const maxDuration = 60;

/**
 * POST /api/garmin/webhook/activities
 * Activity API push (configure it for "Activities" and "Manually Updated
 * Activities"). Body: { activities: [summary…] } or
 * { manuallyUpdatedActivities: [summary…] }, each summary carrying userId.
 *
 * Garmin requires 200 within 30 s, before any processing; anything else is
 * redelivered hourly for 7 days. So: store the raw summaries, answer 200,
 * then turn runs into logs after the response. Only a failed save answers
 * 500, on purpose: Garmin redelivers and nothing is lost.
 */
export async function POST(req: NextRequest) {
  if (!isGarminWebhookForUs(req.headers)) {
    return NextResponse.json({ error: "Unknown client" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    console.warn("garmin activities webhook: body is not JSON");
    return new NextResponse(null, { status: 200 });
  }

  const items = extractPushedActivities(body);
  if (items.length === 0) return new NextResponse(null, { status: 200 });

  let ids: string[];
  try {
    ids = await saveActivityPush(items);
  } catch (err) {
    console.error("garmin activities webhook: save failed", err);
    return NextResponse.json({ error: "Temporarily unavailable" }, { status: 500 });
  }

  waitUntil(
    processInboxItems(ids).catch((err) => console.error("garmin activities processing failed:", err))
  );
  return new NextResponse(null, { status: 200 });
}
