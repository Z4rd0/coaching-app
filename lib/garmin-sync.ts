/**
 * Push / remove a planned session to the athlete's Garmin calendar.
 * SERVER-ONLY (Admin SDK + Garmin tokens).
 *
 * Idempotent by design (MIGRATION-style: re-read state, never assume):
 *  - ids are written to the sync record the moment Garmin returns them, so a
 *    retry after a failure resumes (schedules the existing workout) instead of
 *    creating a second one;
 *  - the record is re-read inside the token callback, which withGarminToken may
 *    run twice (401 → refresh → retry);
 *  - unchanged payload and date → zero Garmin calls (Starter: 200/day/athlete).
 */
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";
import { getAdminDb } from "./firebase-admin";
import {
  GarminNotConnectedError,
  dropGarminPermission,
  getGarminConnection,
  withGarminToken,
} from "./garmin-tokens";
import {
  GarminApiError,
  createGarminSchedule,
  createGarminWorkout,
  deleteGarminSchedule,
  deleteGarminWorkout,
  garminErrorMessage,
  updateGarminSchedule,
  updateGarminWorkout,
} from "./garmin-training";
import {
  findSession,
  sessionDateISO,
  sessionToGarminWorkout,
  upcomingSessions,
  workoutFingerprint,
  type GarminWorkoutSync,
} from "./garmin-workout";
import type { AthleteProgram } from "@/types";

export const WORKOUT_IMPORT = "WORKOUT_IMPORT";
const LOCK_TTL_MS = 60_000;

export interface AthleteRef {
  coachId: string;
  athleteId: string;
  athleteUid: string;
  /** The coach's own training: athleteId === coachId === athleteUid, and the
   *  program is a library program (coaches/{uid}/programs). Sync records still
   *  live under coaches/{uid}/athletes/{uid}/, like the coach's own logs. */
  self?: boolean;
}

/** Where the program lives: the athlete's copy, or the coach's own library. */
export const programPath = (a: AthleteRef, programId: string) =>
  a.self
    ? `coaches/${a.coachId}/programs/${programId}`
    : `coaches/${a.coachId}/athletes/${a.athleteId}/programs/${programId}`;

/** A failure the route turns into a response, with a message for the coach. */
export class GarminSyncError extends Error {
  constructor(
    readonly code:
      | "not_found"
      | "not_convertible"
      | "no_date"
      | "not_connected"
      | "no_permission"
      | "busy",
    message: string,
    readonly errors: string[] = []
  ) {
    super(message);
    this.name = "GarminSyncError";
  }
}

const syncRef = (a: AthleteRef, sessionId: string) =>
  getAdminDb().doc(`coaches/${a.coachId}/athletes/${a.athleteId}/garminWorkouts/${sessionId}`);

async function readSync(ref: DocumentReference): Promise<GarminWorkoutSync | null> {
  const snap = await ref.get();
  return snap.exists ? (snap.data() as GarminWorkoutSync) : null;
}

async function lock(ref: DocumentReference, programId?: string): Promise<void> {
  await getAdminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const lockedAt = snap.exists ? (snap.data()?.lockedAt as number | null | undefined) : null;
    if (lockedAt && Date.now() - lockedAt < LOCK_TTL_MS) {
      throw new GarminSyncError("busy", "Invio a Garmin già in corso per questa seduta: attendi qualche secondo.");
    }
    tx.set(ref, { lockedAt: Date.now(), ...(programId ? { programId } : {}) }, { merge: true });
  });
}

const unlock = (ref: DocumentReference) =>
  ref.set({ lockedAt: FieldValue.delete() }, { merge: true }).catch((err) => {
    console.error("garmin sync unlock failed:", err);
  });

async function assertCanImport(athleteUid: string): Promise<void> {
  const conn = await getGarminConnection(athleteUid);
  if (!conn || Date.now() >= conn.refreshExpiresAt) {
    throw new GarminSyncError(
      "not_connected",
      "L'atleta non ha collegato Garmin (o il collegamento è scaduto): deve collegarlo dalla sua dashboard."
    );
  }
  if (!(conn.permissions ?? []).includes(WORKOUT_IMPORT)) {
    throw new GarminSyncError(
      "no_permission",
      "L'atleta non ha concesso a Coaching App il permesso di importare allenamenti in Garmin Connect."
    );
  }
}

function countSessions(program: AthleteProgram, sessionId: string): number {
  let n = 0;
  for (const c of program.cycles ?? [])
    for (const w of c.weeks ?? []) for (const s of w.sessions ?? []) if (s.id === sessionId) n++;
  return n;
}

export type PushResult =
  | { status: "unchanged"; workoutId: number; scheduleId: number; date: string }
  | { status: "created" | "updated"; workoutId: number; scheduleId: number; date: string };

export async function pushSessionToGarmin(
  a: AthleteRef,
  programId: string,
  sessionId: string
): Promise<PushResult> {
  const db = getAdminDb();
  const programSnap = await db.doc(programPath(a, programId)).get();
  if (!programSnap.exists) throw new GarminSyncError("not_found", "Programma non trovato.");
  const program = programSnap.data() as AthleteProgram;

  const session = findSession(program, sessionId);
  if (!session) throw new GarminSyncError("not_found", "Seduta non trovata nel programma.");
  // Sessions duplicated before ids were stripped on copy share an id: we
  // couldn't tell which one the Garmin workout belongs to.
  if (countSessions(program, sessionId) > 1) {
    throw new GarminSyncError(
      "not_convertible",
      "Questa seduta ha lo stesso identificativo di un'altra (era stata duplicata): eliminala e ricreala, poi riprova."
    );
  }

  const date = sessionDateISO(program, sessionId);
  if (!date) {
    throw new GarminSyncError(
      "no_date",
      "La seduta non ha una data: imposta la data di inizio del programma o fissa la seduta a un giorno."
    );
  }

  const conversion = sessionToGarminWorkout(session, { programSport: program.sport });
  if (!conversion.ok) {
    throw new GarminSyncError(
      "not_convertible",
      "Questa seduta non si può inviare a Garmin.",
      conversion.errors
    );
  }
  const { workout } = conversion;
  const payloadFingerprint = workoutFingerprint(workout, "");

  await assertCanImport(a.athleteUid);

  const ref = syncRef(a, sessionId);
  const before = await readSync(ref);
  if (
    before?.workoutId &&
    before.scheduleId &&
    before.payloadFingerprint === payloadFingerprint &&
    before.date === date
  ) {
    return { status: "unchanged", workoutId: before.workoutId, scheduleId: before.scheduleId, date };
  }

  await lock(ref, programId);
  try {
    return await withGarminToken(a.athleteUid, async (token) => {
      // Re-read: this callback can run twice, and ids saved by the first
      // attempt must be reused, not recreated.
      const rec = (await readSync(ref)) ?? { programId };
      let workoutId = rec.workoutId ?? null;
      let scheduleId = rec.scheduleId ?? null;
      let created = false;

      if (workoutId && rec.payloadFingerprint !== payloadFingerprint) {
        try {
          await updateGarminWorkout(token, workoutId, { ...workout, ownerId: rec.ownerId ?? undefined });
          await ref.set({ payloadFingerprint }, { merge: true });
        } catch (err) {
          // Deleted by the athlete in Garmin Connect: start over. Its schedule
          // went with it.
          if (!(err instanceof GarminApiError && err.kind === "not_found")) throw err;
          workoutId = null;
          scheduleId = null;
        }
      }

      if (!workoutId) {
        const res = await createGarminWorkout(token, workout);
        workoutId = res.workoutId;
        scheduleId = null;
        created = true;
        await ref.set(
          { programId, workoutId, ownerId: res.ownerId, scheduleId: null, date: null, payloadFingerprint },
          { merge: true }
        );
      }

      if (scheduleId && rec.date !== date) {
        try {
          await updateGarminSchedule(token, scheduleId, workoutId, date);
          await ref.set({ date }, { merge: true });
        } catch (err) {
          if (!(err instanceof GarminApiError && err.kind === "not_found")) throw err;
          scheduleId = null;
        }
      }

      if (!scheduleId) {
        scheduleId = await createGarminSchedule(token, workoutId, date);
        await ref.set({ scheduleId, date }, { merge: true });
      }

      await ref.set({ syncedAt: Date.now() }, { merge: true });
      return { status: created ? "created" : "updated", workoutId, scheduleId, date } as const;
    });
  } finally {
    await unlock(ref);
  }
}

export interface UpcomingResult {
  /** Why nothing was attempted, when nothing was. */
  skipped?: "inactive" | "not_connected" | "no_permission";
  sent: { sessionId: string; date: string; status: PushResult["status"] }[];
  failed: { sessionId: string; date: string; error: string; errors?: string[] }[];
  /** Set when Garmin stopped the run half way: the sessions after the last
   *  failed one were not attempted. What was sent before is still in `sent`. */
  error?: string;
}

/** Garmin failures after which every further call would fail the same way. */
const fatal = (err: unknown) =>
  err instanceof GarminApiError && ["rate_limit", "unauthorized", "permission"].includes(err.kind);

/**
 * Automatic send: every endurance session of `programId` dated from `from`
 * for AUTO_SEND_DAYS days goes to Garmin (created, updated or left alone when
 * unchanged — unchanged costs no Garmin call). Only for the program the
 * athlete is following: the active one, not paused or completed. Library
 * programs are templates, so for the coach's own training only the active
 * one counts.
 *
 * Not connected / no permission is not an error here: the coach saved a
 * program, and Garmin is an extra.
 */
export async function pushUpcomingToGarmin(
  a: AthleteRef,
  programId: string,
  from: string
): Promise<UpcomingResult> {
  const result: UpcomingResult = { sent: [], failed: [] };
  const snap = await getAdminDb().doc(programPath(a, programId)).get();
  if (!snap.exists) throw new GarminSyncError("not_found", "Programma non trovato.");
  const program = snap.data() as AthleteProgram & { isActive?: boolean };
  if (!program.isActive || (program.status && program.status !== "active")) {
    return { ...result, skipped: "inactive" };
  }

  try {
    await assertCanImport(a.athleteUid);
  } catch (err) {
    if (err instanceof GarminSyncError && (err.code === "not_connected" || err.code === "no_permission")) {
      return { ...result, skipped: err.code };
    }
    throw err;
  }

  for (const { sessionId, date } of upcomingSessions(program, from)) {
    try {
      const res = await pushSessionToGarmin(a, programId, sessionId);
      result.sent.push({ sessionId, date, status: res.status });
    } catch (err) {
      if (err instanceof GarminSyncError) {
        result.failed.push({ sessionId, date, error: err.message, ...(err.errors.length ? { errors: err.errors } : {}) });
        continue;
      }
      if (err instanceof GarminApiError) {
        console.error("garmin auto-send failed for", sessionId, err.message);
        result.failed.push({ sessionId, date, error: garminErrorMessage(err) });
        if (fatal(err)) {
          if (err.kind === "permission") {
            await dropGarminPermission(a.athleteUid, WORKOUT_IMPORT).catch((e) =>
              console.error("dropGarminPermission failed:", e)
            );
          }
          return { ...result, error: garminErrorMessage(err) };
        }
        continue;
      }
      if (err instanceof GarminNotConnectedError) {
        const error = "Il collegamento Garmin è scaduto: va ricollegato dalla dashboard.";
        result.failed.push({ sessionId, date, error });
        return { ...result, error };
      }
      throw err;
    }
  }
  return result;
}

/**
 * Remove the session's workout from Garmin (schedule first, then workout) and
 * forget the record. If the athlete is no longer connected Garmin is out of
 * reach: only our record is dropped, and `garmin: false` says so.
 */
export async function removeSessionFromGarmin(
  a: AthleteRef,
  sessionId: string
): Promise<{ removed: boolean; garmin: boolean }> {
  const ref = syncRef(a, sessionId);
  const rec = await readSync(ref);
  if (!rec?.workoutId && !rec?.scheduleId) {
    if (rec) await ref.delete();
    return { removed: false, garmin: false };
  }

  const conn = await getGarminConnection(a.athleteUid);
  if (!conn || Date.now() >= conn.refreshExpiresAt) {
    await ref.delete();
    return { removed: true, garmin: false };
  }

  await lock(ref);
  try {
    await withGarminToken(a.athleteUid, async (token) => {
      const cur = (await readSync(ref)) ?? rec;
      if (cur.scheduleId) {
        await deleteGarminSchedule(token, cur.scheduleId);
        await ref.set({ scheduleId: null }, { merge: true });
      }
      if (cur.workoutId) await deleteGarminWorkout(token, cur.workoutId);
    });
    await ref.delete();
    return { removed: true, garmin: true };
  } finally {
    // After a successful delete the doc is gone; recreating it with only an
    // unlock would leave a ghost record, so unlock only if it still exists.
    if ((await ref.get()).exists) await unlock(ref);
  }
}

/**
 * Sessions of `programId` that were sent to Garmin but no longer exist in the
 * program: remove them from Garmin. Called after the coach saves a program.
 */
export async function cleanupRemovedSessions(
  a: AthleteRef,
  programId: string
): Promise<{ removed: string[]; failed: string[] }> {
  const db = getAdminDb();
  const programSnap = await db.doc(programPath(a, programId)).get();
  const present = new Set<string>();
  if (programSnap.exists) {
    const program = programSnap.data() as AthleteProgram;
    for (const c of program.cycles ?? [])
      for (const w of c.weeks ?? []) for (const s of w.sessions ?? []) if (s.id) present.add(s.id);
  }

  const records = await db
    .collection(`coaches/${a.coachId}/athletes/${a.athleteId}/garminWorkouts`)
    .where("programId", "==", programId)
    .get();

  const removed: string[] = [];
  const failed: string[] = [];
  for (const doc of records.docs) {
    if (present.has(doc.id)) continue;
    try {
      await removeSessionFromGarmin(a, doc.id);
      removed.push(doc.id);
    } catch (err) {
      console.error("garmin cleanup failed for", doc.id, err);
      failed.push(doc.id);
      // A rate limit will fail the rest too: stop spending calls.
      if (err instanceof GarminApiError && err.kind === "rate_limit") break;
    }
  }
  return { removed, failed };
}
