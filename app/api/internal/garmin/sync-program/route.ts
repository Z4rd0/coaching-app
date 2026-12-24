import { NextRequest, NextResponse } from "next/server";
import { garminErrorResponse, resolveAthleteOfCoach } from "@/lib/garmin-route";
import { cleanupRemovedSessions, pushUpcomingToGarmin } from "@/lib/garmin-sync";
import { autoSendFromDate } from "@/lib/garmin-workout";
import { checkInternalSecret } from "@/lib/internal-auth";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const isId = (v: unknown): v is string => typeof v === "string" && v !== "" && !v.includes("/");

/**
 * POST /api/internal/garmin/sync-program — server only, called by coaching-mcp
 * after it writes a program. Authorization: Bearer $MCP_SHARED_SECRET.
 * Body: { coachId, athleteId, programId, from?, cleanup? }
 *
 * `cleanup` first removes from Garmin the sessions no longer in the program;
 * then the next 7 days are sent, if the program is the active one. The secret
 * says who is calling, not whose athlete it is: that is checked here.
 */
export async function POST(req: NextRequest) {
  const auth = checkInternalSecret(req.headers.get("authorization"));
  if (auth === "off") return NextResponse.json({ error: "MCP_SHARED_SECRET non configurato" }, { status: 503 });
  if (auth === "denied") return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });

  const body = (await req.json().catch(() => null)) ?? {};
  const { coachId, athleteId, programId } = body;
  if (!isId(coachId) || !isId(programId)) {
    return NextResponse.json({ error: "Parametri mancanti" }, { status: 400 });
  }

  let athleteUid: string | undefined;
  try {
    const athlete = await resolveAthleteOfCoach(coachId, athleteId);
    if (athlete instanceof NextResponse) {
      // An athlete without an account simply has no Garmin: nothing to send.
      if (athlete.status === 409) return NextResponse.json({ skipped: "not_connected", sent: [], failed: [] });
      return athlete;
    }
    athleteUid = athlete.athleteUid;

    // A failed cleanup leaves an extra workout on Garmin; it must not also
    // keep the new ones from arriving.
    let cleanup: { removed: string[]; failed: string[]; error?: string } | undefined;
    if (body.cleanup === true) {
      cleanup = await cleanupRemovedSessions(athlete, programId).catch((err) => {
        console.error("garmin cleanup failed:", err);
        return { removed: [], failed: [], error: "Pulizia delle sedute eliminate non riuscita." };
      });
    }

    const from = autoSendFromDate(body.from, new Date());
    const result = await pushUpcomingToGarmin(athlete, programId, from);
    return NextResponse.json({ ...result, ...(cleanup ? { cleanup } : {}) });
  } catch (err) {
    return garminErrorResponse(err, athleteUid);
  }
}
