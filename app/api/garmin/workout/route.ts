import { NextRequest, NextResponse } from "next/server";
import { garminErrorResponse, resolveCoachAthlete } from "@/lib/garmin-route";
import { pushSessionToGarmin, removeSessionFromGarmin } from "@/lib/garmin-sync";

/**
 * POST /api/garmin/workout — Body: { athleteId, programId, sessionId }
 * Coach only. Creates the session's workout on the athlete's Garmin Connect and
 * schedules it on the session's date; a second call updates it in place
 * (workout and/or date), or does nothing when it hasn't changed.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const athlete = await resolveCoachAthlete(req, body.athleteId);
  if (athlete instanceof NextResponse) return athlete;

  const { programId, sessionId } = body;
  if (typeof programId !== "string" || !programId || typeof sessionId !== "string" || !sessionId) {
    return NextResponse.json({ error: "Parametri mancanti" }, { status: 400 });
  }
  try {
    return NextResponse.json(await pushSessionToGarmin(athlete, programId, sessionId));
  } catch (err) {
    return garminErrorResponse(err, athlete.athleteUid);
  }
}

/**
 * DELETE /api/garmin/workout — Body: { athleteId, sessionId }
 * Coach only. Removes the session's workout and schedule from Garmin.
 */
export async function DELETE(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const athlete = await resolveCoachAthlete(req, body.athleteId);
  if (athlete instanceof NextResponse) return athlete;

  const { sessionId } = body;
  if (typeof sessionId !== "string" || !sessionId) {
    return NextResponse.json({ error: "Parametri mancanti" }, { status: 400 });
  }
  try {
    return NextResponse.json(await removeSessionFromGarmin(athlete, sessionId));
  } catch (err) {
    return garminErrorResponse(err, athlete.athleteUid);
  }
}
