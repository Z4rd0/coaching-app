import { NextRequest, NextResponse } from "next/server";
import { garminErrorResponse, resolveCoachAthlete } from "@/lib/garmin-route";
import { cleanupRemovedSessions } from "@/lib/garmin-sync";

/**
 * POST /api/garmin/workout/cleanup — Body: { athleteId, programId }
 * Coach only, called after a program save: sessions that were sent to Garmin
 * and are no longer in the program are removed from Garmin too.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const athlete = await resolveCoachAthlete(req, body.athleteId);
  if (athlete instanceof NextResponse) return athlete;

  if (typeof body.programId !== "string" || !body.programId) {
    return NextResponse.json({ error: "Parametri mancanti" }, { status: 400 });
  }
  try {
    return NextResponse.json(await cleanupRemovedSessions(athlete, body.programId));
  } catch (err) {
    return garminErrorResponse(err, athlete.athleteUid);
  }
}
