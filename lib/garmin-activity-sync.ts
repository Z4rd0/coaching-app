/**
 * Garmin activity push → inbox → workout log. SERVER-ONLY (Admin SDK).
 *
 * Two steps, so the webhook answers Garmin within its 30 s (and before any
 * processing, as the Activity API requires):
 *  1. saveActivityPush: each pushed summary is stored raw in
 *     `garminActivities/{kind}:{summaryId}` with status "pending". `create`
 *     makes Garmin's redeliveries harmless.
 *  2. processInboxItem: claims the record, decides (lib/garmin-activity.ts,
 *     pure) and writes the log `garmin_{summaryId}` with `create`, so a run
 *     becomes at most one log however often it is processed.
 * Step 2 runs after the response (waitUntil) and again from the daily sweep
 * for anything left pending or failed.
 *
 * Garmin data must never be used to train or evaluate AI models.
 */
import { FieldValue, Timestamp, type DocumentReference } from "firebase-admin/firestore";
import { getAdminDb } from "./firebase-admin";
import { getGarminConsent, uidForGarminUser } from "./garmin-tokens";
import { isConsentActive } from "./garmin-consent";
import {
  activityLocalDate,
  buildGarminLog,
  decideImport,
  garminLogId,
  inboxDocId,
  importableSport,
  parseGarminActivity,
  sessionsOn,
  type DayLog,
  type GarminActivityKind,
  lapsForLog,
  type GarminActivity,
  type PushedActivity,
} from "./garmin-activity";
import type { Cycle, Lap, Session } from "@/types";

export const GARMIN_ACTIVITY_INBOX = "garminActivities";

export type InboxStatus =
  | "pending"
  | "processing"
  | "done"
  | "duplicate"
  | "ignored"
  | "unknown_user"
  | "no_owner"
  /** An athlete who never accepted that the coach sees their data. */
  | "no_consent"
  | "invalid"
  | "error"
  /** Still failing after MAX_ATTEMPTS: left for a person to look at. */
  | "failed";

/** Statuses the sweep picks up again. */
export const RETRYABLE_STATUSES: InboxStatus[] = ["pending", "processing", "error"];
export const MAX_ATTEMPTS = 5;
/** A claim older than this is considered dead (the function was killed). */
const CLAIM_TTL_MS = 2 * 60_000;

interface InboxRecord {
  kind: GarminActivityKind;
  garminUserId: string;
  summaryId: string;
  payload?: Record<string, unknown>;
  status: InboxStatus;
  attempts?: number;
  claimedAt?: number;
}

const inbox = () => getAdminDb().collection(GARMIN_ACTIVITY_INBOX);

const isAlreadyExists = (err: unknown) =>
  !!err && typeof err === "object" && (err as { code?: unknown }).code === 6;

/**
 * Store every pushed summary as it arrived. Returns the inbox ids to process
 * (a redelivered one is included: processing skips it if it was handled).
 * Throws when Firestore fails, so the webhook can answer non-200 and Garmin
 * redelivers.
 */
export async function saveActivityPush(items: PushedActivity[]): Promise<string[]> {
  const ids = await Promise.all(
    items.map(async (it) => {
      const id = inboxDocId(it.kind, it.summaryId);
      try {
        await inbox().doc(id).create({
          kind: it.kind,
          garminUserId: it.garminUserId,
          summaryId: it.summaryId,
          payload: it.raw,
          status: "pending" satisfies InboxStatus,
          attempts: 0,
          receivedAt: FieldValue.serverTimestamp(),
        });
      } catch (err) {
        if (!isAlreadyExists(err)) throw err;
      }
      return id;
    })
  );
  return Array.from(new Set(ids));
}

// ─── Processing ───────────────────────────────────────────────────────────────

interface Outcome {
  status: InboxStatus;
  reason?: string;
  logPath?: string;
  duplicateOf?: string;
  /** Data we will never use is not kept. */
  dropPayload?: boolean;
}

interface Owner {
  coachId: string;
  athleteId: string;
  writtenBy: "athlete" | "coach";
  /** The coach's own training: programs live in their library. */
  self: boolean;
}

/** Same resolution as lib/log-auth.ts: an athlete has an athleteAccess doc; a
 *  coach logging their own training ("Il mio allenamento") writes under
 *  coaches/{uid}/athletes/{uid}/logs. */
async function resolveOwner(uid: string): Promise<Owner | null> {
  const db = getAdminDb();
  const access = await db.doc(`athleteAccess/${uid}`).get();
  if (access.exists) {
    const a = access.data()!;
    if (typeof a.coachId === "string" && typeof a.athleteId === "string") {
      return { coachId: a.coachId, athleteId: a.athleteId, writtenBy: "athlete", self: false };
    }
  }
  const coach = await db.doc(`coaches/${uid}`).get();
  if (coach.exists) return { coachId: uid, athleteId: uid, writtenBy: "coach", self: true };
  return null;
}

/** The program(s) the owner is following: active, not paused or completed
 *  (same rule as the automatic Garmin send). */
async function activePrograms(owner: Owner) {
  const path = owner.self
    ? `coaches/${owner.coachId}/programs`
    : `coaches/${owner.coachId}/athletes/${owner.athleteId}/programs`;
  const snap = await getAdminDb().collection(path).where("isActive", "==", true).get();
  return snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as { startDate?: string; sport?: string; cycles?: Cycle[]; status?: string }) }))
    .filter((p) => !p.status || p.status === "active")
    .map((p) => ({ id: p.id, startDate: p.startDate, sport: p.sport, cycles: p.cycles ?? [] }));
}

/** Sessions of `date` already put on the owner's Garmin calendar. */
async function sentToGarminOn(owner: Owner, date: string): Promise<Set<string>> {
  const snap = await getAdminDb()
    .collection(`coaches/${owner.coachId}/athletes/${owner.athleteId}/garminWorkouts`)
    .where("date", "==", date)
    .get();
  return new Set(snap.docs.map((d) => d.id));
}

/** Logs dated on `date`. Logs are stored at noon (local or UTC), so the UTC
 *  day holds them. */
async function logsOn(logsPath: string, date: string): Promise<DayLog[]> {
  const start = new Date(`${date}T00:00:00Z`);
  const end = new Date(start.getTime() + 86_400_000);
  const snap = await getAdminDb()
    .collection(logsPath)
    .where("date", ">=", Timestamp.fromDate(start))
    .where("date", "<", Timestamp.fromDate(end))
    .get();
  return snap.docs.map((d) => {
    const l = d.data();
    return {
      id: d.id,
      sessionId: l.sessionRef?.sessionId,
      sessionType: l.sessionType ?? l.plannedSession?.type,
      actualDurationMin: l.actualDurationMin,
      distanceMeters: l.cardioLog?.distanceMeters,
      title: l.plannedSession?.title,
      provider: l.source?.provider,
    };
  });
}

/**
 * Laps arriving for a run that already has a log (summary and details are
 * pushed separately, in any order): added when the log has none. Laps are
 * not an editable field, so nothing the athlete typed is overwritten.
 * `garminOnly` limits it to logs this import wrote.
 */
async function attachLaps(
  ref: DocumentReference,
  activity: GarminActivity,
  garminOnly: boolean
): Promise<boolean> {
  if (!activity.laps?.length) return false;
  return getAdminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const log = snap.data() as { laps?: Lap[]; source?: { provider?: string }; plannedSession?: Session };
    if (log.laps?.length) return false;
    if (garminOnly && log.source?.provider !== "garmin") return false;
    tx.update(ref, { ...lapsForLog(activity.laps, log.plannedSession, importableSport(activity)), lapsSource: "garmin" });
    return true;
  });
}

async function alreadyImported(ref: DocumentReference, activity: GarminActivity): Promise<Outcome> {
  if (await attachLaps(ref, activity, true)) return { status: "done", reason: "laps_added", logPath: ref.path };
  return { status: "duplicate", reason: "already_imported", duplicateOf: ref.path };
}

async function importActivity(rec: InboxRecord): Promise<Outcome> {
  const activity = rec.payload ? parseGarminActivity(rec.payload) : null;
  if (!activity) return { status: "invalid", reason: "missing_fields" };
  const sport = importableSport(activity);
  if (!sport) {
    return { status: "ignored", reason: `type:${activity.activityType}`, dropPayload: true };
  }

  const uid = await uidForGarminUser(rec.garminUserId);
  if (!uid) return { status: "unknown_user", dropPayload: true };
  const owner = await resolveOwner(uid);
  if (!owner) return { status: "no_owner", dropPayload: true };
  // An athlete's log is read by their coach. A coach's own log is not shared.
  if (!owner.self && !isConsentActive(await getGarminConsent(uid))) {
    return { status: "no_consent", dropPayload: true };
  }

  const logsPath = `coaches/${owner.coachId}/athletes/${owner.athleteId}/logs`;
  const logRef = getAdminDb().collection(logsPath).doc(garminLogId(activity));
  // Already imported (the summary, its details, or a manual edit of a run we
  // have): the athlete may have edited the log since, so it is never
  // overwritten; only missing laps are added.
  if ((await logRef.get()).exists) return alreadyImported(logRef, activity);

  const date = activityLocalDate(activity);
  const [programs, sent, dayLogs] = await Promise.all([
    activePrograms(owner),
    sentToGarminOn(owner, date),
    logsOn(logsPath, date),
  ]);
  const candidates = programs.flatMap((p) => sessionsOn(p, date, sport));
  const decision = decideImport(candidates, dayLogs, activity, sent);
  if (decision.action === "duplicate") {
    const dupRef = getAdminDb().collection(logsPath).doc(decision.logId);
    // The same planned session already logged by hand or from Strava: the
    // run is the same, so its Garmin laps are worth having there.
    if (decision.reason === "same_session" && (await attachLaps(dupRef, activity, false))) {
      return { status: "duplicate", reason: "same_session_laps_added", duplicateOf: dupRef.path };
    }
    return { status: "duplicate", reason: decision.reason, duplicateOf: dupRef.path };
  }

  try {
    await logRef.create({
      ...buildGarminLog(activity, decision.match, owner.writtenBy),
      date: Timestamp.fromDate(new Date(`${date}T12:00:00Z`)),
      createdAt: FieldValue.serverTimestamp(),
    });
  } catch (err) {
    if (!isAlreadyExists(err)) throw err;
    return alreadyImported(logRef, activity);
  }
  return { status: "done", logPath: logRef.path, ...(decision.match ? {} : { reason: "free_run" }) };
}

/** Take the record for this run, or null when it's done, being processed by
 *  another invocation, or out of attempts. */
async function claim(id: string): Promise<InboxRecord | null> {
  const ref = inbox().doc(id);
  return getAdminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const rec = snap.data() as InboxRecord;
    if (!RETRYABLE_STATUSES.includes(rec.status)) return null;
    if (rec.status === "processing" && rec.claimedAt && Date.now() - rec.claimedAt < CLAIM_TTL_MS) return null;
    if ((rec.attempts ?? 0) >= MAX_ATTEMPTS) {
      // Out of the sweep for good, or it would fill every batch forever.
      tx.update(ref, { status: "failed", claimedAt: FieldValue.delete() });
      return null;
    }
    tx.update(ref, { status: "processing", claimedAt: Date.now(), attempts: FieldValue.increment(1) });
    return rec;
  });
}

/** Process one inbox record. Never throws: failures are recorded on it. */
export async function processInboxItem(id: string): Promise<InboxStatus | null> {
  const ref = inbox().doc(id);
  let rec: InboxRecord | null;
  try {
    rec = await claim(id);
  } catch (err) {
    console.error("garmin activity claim failed:", id, err);
    return null;
  }
  if (!rec) return null;

  try {
    const o = await importActivity(rec);
    await ref.update({
      status: o.status,
      processedAt: FieldValue.serverTimestamp(),
      claimedAt: FieldValue.delete(),
      error: FieldValue.delete(),
      ...(o.reason ? { reason: o.reason } : {}),
      ...(o.logPath ? { logPath: o.logPath } : {}),
      ...(o.duplicateOf ? { duplicateOf: o.duplicateOf } : {}),
      ...(o.dropPayload ? { payload: FieldValue.delete() } : {}),
    });
    return o.status;
  } catch (err) {
    console.error("garmin activity import failed:", id, err);
    await ref
      .update({
        status: "error",
        error: String(err instanceof Error ? err.message : err).slice(0, 500),
        claimedAt: FieldValue.delete(),
      })
      .catch((e) => console.error("garmin activity status update failed:", id, e));
    return "error";
  }
}

/** One at a time: a push rarely holds more than a few activities, and order
 *  matters on a double-session day (the first run takes the first session). */
export async function processInboxItems(ids: string[]): Promise<Partial<Record<InboxStatus, number>>> {
  const counts: Partial<Record<InboxStatus, number>> = {};
  for (const id of ids) {
    const s = await processInboxItem(id);
    if (s) counts[s] = (counts[s] ?? 0) + 1;
  }
  return counts;
}

/** The sweep: records still pending, abandoned mid-processing or failed. */
export async function processPendingActivities(limit = 100) {
  const snap = await inbox().where("status", "in", RETRYABLE_STATUSES).limit(limit).get();
  return processInboxItems(snap.docs.map((d) => d.id));
}
