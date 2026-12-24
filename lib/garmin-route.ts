/**
 * Shared plumbing for the coach-facing Garmin routes: who may act on which
 * athlete, and how sync failures become HTTP responses.
 */
import { NextResponse, type NextRequest } from "next/server";
import { verifyRequestAuth } from "./server-auth";
import { resolveLogContext } from "./log-auth";
import { GarminApiError, garminErrorMessage } from "./garmin-training";
import { GarminNotConnectedError, dropGarminPermission } from "./garmin-tokens";
import { GarminSyncError, WORKOUT_IMPORT, type AthleteRef } from "./garmin-sync";

/** The caller must be the coach who owns `athleteId`, and the athlete must
 *  have an account (the Garmin link belongs to their uid). */
export async function resolveCoachAthlete(
  req: NextRequest,
  athleteId: unknown
): Promise<AthleteRef | NextResponse> {
  const caller = await verifyRequestAuth(req);
  if (!caller) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
  return resolveAthleteOfCoach(caller.uid, athleteId);
}

/** Same check for a caller already identified another way (the MCP server).
 *  Ownership is read from Firestore, never taken from the request. */
export async function resolveAthleteOfCoach(
  coachUid: string,
  athleteId: unknown
): Promise<AthleteRef | NextResponse> {
  // Ids end up in document paths: a slash would point somewhere else.
  if (typeof athleteId !== "string" || !athleteId || athleteId.includes("/")) {
    return NextResponse.json({ error: "Parametri mancanti" }, { status: 400 });
  }
  const ctx = await resolveLogContext(coachUid, athleteId);
  // The coach's own training ("Il mio allenamento"): their own Garmin, their
  // own library program. resolveLogContext has already proved they are a coach.
  if (athleteId === coachUid) {
    if (!ctx || ctx.callerRole !== "coach") {
      return NextResponse.json({ error: "Non autorizzato" }, { status: 403 });
    }
    return { coachId: coachUid, athleteId: coachUid, athleteUid: coachUid, self: true };
  }
  if (!ctx || ctx.callerRole !== "coach" || ctx.athleteId !== athleteId) {
    return NextResponse.json({ error: "Non autorizzato" }, { status: 403 });
  }
  if (!ctx.athleteUid) {
    return NextResponse.json(
      { error: "L'atleta non ha ancora accettato l'invito: non può collegare Garmin.", code: "not_connected" },
      { status: 409 }
    );
  }
  return { coachId: ctx.coachId, athleteId: ctx.athleteId, athleteUid: ctx.athleteUid };
}

const SYNC_STATUS: Record<GarminSyncError["code"], number> = {
  not_found: 404,
  not_convertible: 422,
  no_date: 422,
  not_connected: 409,
  no_permission: 412,
  busy: 409,
};

/** Every failure → { error, code, errors? } with a message the coach can act on. */
export async function garminErrorResponse(err: unknown, athleteUid?: string): Promise<NextResponse> {
  if (err instanceof GarminSyncError) {
    return NextResponse.json(
      { error: err.message, code: err.code, ...(err.errors.length ? { errors: err.errors } : {}) },
      { status: SYNC_STATUS[err.code] }
    );
  }
  if (err instanceof GarminNotConnectedError) {
    return NextResponse.json(
      {
        error: "Il collegamento Garmin dell'atleta è scaduto: deve ricollegare Garmin dalla sua dashboard.",
        code: "not_connected",
      },
      { status: 409 }
    );
  }
  if (err instanceof GarminApiError) {
    console.error("garmin training api:", err.message);
    if (err.kind === "permission" && athleteUid) {
      await dropGarminPermission(athleteUid, WORKOUT_IMPORT).catch((e) =>
        console.error("dropGarminPermission failed:", e)
      );
    }
    // Garmin's 401 is about the athlete's token, not our caller: don't send a
    // 401 the client would read as "you are logged out".
    const status =
      err.kind === "permission" ? 412 : err.kind === "rate_limit" ? 429 : err.kind === "unauthorized" ? 409 : 502;
    const res = NextResponse.json(
      { error: garminErrorMessage(err), code: err.kind },
      { status }
    );
    if (err.kind === "rate_limit" && err.retryAfterSec != null) {
      res.headers.set("Retry-After", String(err.retryAfterSec));
    }
    return res;
  }
  console.error("garmin workout route error:", err);
  return NextResponse.json({ error: "Errore interno", code: "server" }, { status: 500 });
}
