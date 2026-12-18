import { NextRequest, NextResponse } from "next/server";
import { resolveCoachAthlete } from "@/lib/garmin-route";
import { getGarminConnection, getGarminConsent } from "@/lib/garmin-tokens";
import { isAiAllowed } from "@/lib/garmin-consent";
import { WORKOUT_IMPORT } from "@/lib/garmin-sync";

/**
 * GET /api/garmin/athlete-status?athleteId=… — coach only.
 * Whether the athlete's Garmin is connected and accepts workouts. Never
 * returns tokens or the Garmin user id.
 */
export async function GET(req: NextRequest) {
  const athleteId = new URL(req.url).searchParams.get("athleteId");
  const athlete = await resolveCoachAthlete(req, athleteId);
  if (athlete instanceof NextResponse) {
    // An athlete without an account simply isn't connected.
    if (athlete.status === 409) return NextResponse.json({ connected: false, canImportWorkouts: false });
    return athlete;
  }
  const [conn, consent] = await Promise.all([
    getGarminConnection(athlete.athleteUid),
    getGarminConsent(athlete.athleteUid),
  ]);
  const connected = !!conn && Date.now() < conn.refreshExpiresAt;
  return NextResponse.json({
    connected,
    /** The athlete lets Claude read their Garmin data. */
    aiAllowed: isAiAllowed(consent),
    canImportWorkouts: connected && (conn!.permissions ?? []).includes(WORKOUT_IMPORT),
  });
}
