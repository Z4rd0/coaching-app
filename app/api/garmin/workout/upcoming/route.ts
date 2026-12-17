import { NextRequest, NextResponse } from "next/server";
import { garminErrorResponse, resolveCoachAthlete } from "@/lib/garmin-route";
import { pushUpcomingToGarmin } from "@/lib/garmin-sync";
import { autoSendFromDate } from "@/lib/garmin-workout";

/**
 * POST /api/garmin/workout/upcoming — Body: { athleteId, programId, from? }
 * Coach only, called after a program is saved or made active: the endurance
 * sessions of the next 7 days go to the athlete's Garmin calendar.
 * `from` is the caller's local "today" (YYYY-MM-DD); the server accepts it only
 * within a day of its own date, so a wrong clock can't schedule far away.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const athlete = await resolveCoachAthlete(req, body.athleteId);
  if (athlete instanceof NextResponse) {
    // An athlete without an account simply has no Garmin: nothing to send.
    if (athlete.status === 409) return NextResponse.json({ skipped: "not_connected", sent: [], failed: [] });
    return athlete;
  }

  if (typeof body.programId !== "string" || !body.programId) {
    return NextResponse.json({ error: "Parametri mancanti" }, { status: 400 });
  }
  try {
    const from = autoSendFromDate(body.from, new Date());
    return NextResponse.json(await pushUpcomingToGarmin(athlete, body.programId, from));
  } catch (err) {
    return garminErrorResponse(err, athlete.athleteUid);
  }
}
