/**
 * Garmin Activity API (push) → workout log. PURE: no Firestore, no fetch, so
 * every decision here is unit-tested (lib/garmin-activity.test.ts). The
 * server side that reads/writes Firestore is lib/garmin-activity-sync.ts.
 *
 * Starter access is push-only: Garmin POSTs the activity summary itself, so
 * importing a run needs no API call and no token. A summary carries NO
 * workout id, so the planned session is found by local date (and, on days
 * with several running sessions, by what was sent to Garmin, the activity
 * name and the duration).
 *
 * Garmin data must never be used to train or evaluate AI models: nothing here
 * (or in the log it produces) is sent to an AI service.
 */
import { normalizeSession } from "./segments";
import { sessionDateISO } from "./garmin-workout";
import type { CardioLog, Cycle, LogSource, Session, WorkoutLog } from "@/types";

// ─── Push payload ─────────────────────────────────────────────────────────────

/** Summary types we accept on the activity webhook. Both carry the same
 *  activity summary model. */
export const GARMIN_ACTIVITY_LIST_KEYS = ["activities", "manuallyUpdatedActivities"] as const;
export type GarminActivityKind = (typeof GARMIN_ACTIVITY_LIST_KEYS)[number];

export interface PushedActivity {
  kind: GarminActivityKind;
  garminUserId: string;
  summaryId: string;
  /** The item exactly as Garmin sent it. */
  raw: Record<string, unknown>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** summaryId is documented as a string, activityId shows up as a number. */
const idString = (v: unknown): string | null =>
  typeof v === "string" && v.trim()
    ? v.trim()
    : typeof v === "number" && Number.isFinite(v)
      ? String(v)
      : null;

/**
 * Every activity in a push body, whatever list it came in. Items without a
 * userId or summaryId can't be stored or attributed and are dropped.
 */
export function extractPushedActivities(body: unknown): PushedActivity[] {
  if (!isRecord(body)) return [];
  const out: PushedActivity[] = [];
  for (const kind of GARMIN_ACTIVITY_LIST_KEYS) {
    const list = body[kind];
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!isRecord(raw)) continue;
      const garminUserId = idString(raw.userId);
      const summaryId = idString(raw.summaryId);
      if (garminUserId && summaryId) out.push({ kind, garminUserId, summaryId, raw });
    }
  }
  return out;
}

/** Firestore id of the inbox record. The kind is part of it: a manual edit on
 *  Garmin Connect may reuse the original summaryId and must not be mistaken
 *  for a redelivery. Slashes are not allowed in document ids. */
export const inboxDocId = (kind: GarminActivityKind, summaryId: string) =>
  `${kind}:${summaryId}`.replace(/\//g, "_");

/** One Garmin activity is one log, whichever list delivered it. */
export const garminLogId = (summaryId: string) => `garmin_${summaryId}`.replace(/\//g, "_");

// ─── Activity summary ─────────────────────────────────────────────────────────

export interface GarminActivity {
  summaryId: string;
  activityId?: string;
  activityName?: string;
  activityType: string;
  startTimeInSeconds: number;
  startTimeOffsetInSeconds: number;
  durationInSeconds: number;
  distanceInMeters?: number;
  averageSpeedInMetersPerSecond?: number;
  averageHeartRateInBeatsPerMinute?: number;
  maxHeartRateInBeatsPerMinute?: number;
  activeKilocalories?: number;
  deviceName?: string;
  isParent?: boolean;
  manual?: boolean;
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" && v.trim() ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

/** The only place Garmin's field names are read. Null when the essentials
 *  (id, type, start, duration) are missing. Absent fields stay absent. */
export function parseGarminActivity(raw: Record<string, unknown>): GarminActivity | null {
  const summaryId = idString(raw.summaryId);
  const activityType = str(raw.activityType);
  const start = num(raw.startTimeInSeconds);
  const duration = num(raw.durationInSeconds);
  if (!summaryId || !activityType || start === undefined || duration === undefined) return null;

  const optional: Partial<GarminActivity> = {
    activityId: idString(raw.activityId) ?? undefined,
    activityName: str(raw.activityName),
    distanceInMeters: num(raw.distanceInMeters),
    averageSpeedInMetersPerSecond: num(raw.averageSpeedInMetersPerSecond),
    averageHeartRateInBeatsPerMinute: num(raw.averageHeartRateInBeatsPerMinute),
    maxHeartRateInBeatsPerMinute: num(raw.maxHeartRateInBeatsPerMinute),
    activeKilocalories: num(raw.activeKilocalories),
    deviceName: str(raw.deviceName),
    isParent: bool(raw.isParent),
    manual: bool(raw.manual),
  };
  const a: GarminActivity = {
    summaryId,
    activityType: activityType.toUpperCase(),
    startTimeInSeconds: start,
    startTimeOffsetInSeconds: num(raw.startTimeOffsetInSeconds) ?? 0,
    durationInSeconds: duration,
  };
  for (const [k, v] of Object.entries(optional)) {
    if (v !== undefined) (a as unknown as Record<string, unknown>)[k] = v;
  }
  return a;
}

/** Garmin's running activity types (Activity API, Appendix A). */
export const RUNNING_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  "RUNNING",
  "INDOOR_RUNNING",
  "OBSTACLE_RUN",
  "STREET_RUNNING",
  "TRACK_RUNNING",
  "TRAIL_RUNNING",
  "TREADMILL_RUNNING",
  "ULTRA_RUN",
  "VIRTUAL_RUN",
]);

/** A run we turn into a log. A multisport parent is only a container: its
 *  running leg arrives as a child activity of its own. */
export const isImportableRun = (a: GarminActivity) =>
  RUNNING_ACTIVITY_TYPES.has(a.activityType) && !a.isParent && a.durationInSeconds > 0;

/**
 * The day the run happened on the athlete's watch, "YYYY-MM-DD". The offset
 * shifts UTC to the device's local time, so reading the shifted instant with
 * UTC getters gives the local calendar day whatever the server's timezone.
 */
export function activityLocalDate(
  a: Pick<GarminActivity, "startTimeInSeconds" | "startTimeOffsetInSeconds">
): string {
  return new Date((a.startTimeInSeconds + a.startTimeOffsetInSeconds) * 1000)
    .toISOString()
    .slice(0, 10);
}

/** m/s → "m:ss" per km, the format the log form writes. */
export function speedToPaceString(speedMs: number | undefined): string | undefined {
  if (!speedMs || speedMs <= 0) return undefined;
  const total = Math.round(1000 / speedMs);
  if (total >= 60 * 60) return undefined; // slower than 60 min/km: not a pace
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function activityToCardioLog(a: GarminActivity): CardioLog {
  const c: CardioLog = {};
  if (a.averageHeartRateInBeatsPerMinute) c.avgHeartRate = Math.round(a.averageHeartRateInBeatsPerMinute);
  if (a.maxHeartRateInBeatsPerMinute) c.maxHeartRate = Math.round(a.maxHeartRateInBeatsPerMinute);
  if (a.distanceInMeters) c.distanceMeters = Math.round(a.distanceInMeters);
  const pace = speedToPaceString(a.averageSpeedInMetersPerSecond);
  if (pace) c.avgPaceMinPerKm = pace;
  if (a.activeKilocalories) c.calories = Math.round(a.activeKilocalories);
  return c;
}

export const activityDurationMin = (a: Pick<GarminActivity, "durationInSeconds">) =>
  Math.max(1, Math.round(a.durationInSeconds / 60));

// ─── Matching the planned session ─────────────────────────────────────────────

export interface CandidateSession {
  programId: string;
  sessionId: string;
  session: Session;
}

/** Endurance sessions (the ones a run can fulfil) of a program dated `date`. */
export function runningSessionsOn(
  program: { id: string; startDate?: string; cycles: Cycle[] },
  date: string
): CandidateSession[] {
  const out: CandidateSession[] = [];
  for (const cycle of program.cycles ?? [])
    for (const week of cycle.weeks ?? [])
      for (const session of week.sessions ?? []) {
        if (!session.id || session.type === "rest") continue;
        if (!normalizeSession(session).some((s) => s.kind === "endurance")) continue;
        if (sessionDateISO(program, session.id) === date) {
          out.push({ programId: program.id, sessionId: session.id, session });
        }
      }
  return out;
}

const sameText = (a?: string, b?: string) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Which candidate the run fulfils. One candidate → that one. Several → the
 * one sent to Garmin for that day, then the one whose title is the activity
 * name (Garmin may name the activity after the workout), then the closest
 * planned duration.
 */
export function pickSession(
  candidates: CandidateSession[],
  activity: GarminActivity,
  sentToGarmin: ReadonlySet<string>
): CandidateSession | null {
  if (candidates.length <= 1) return candidates[0] ?? null;
  const score = (c: CandidateSession) =>
    (sentToGarmin.has(c.sessionId) ? 2 : 0) + (sameText(c.session.title, activity.activityName) ? 4 : 0);
  const gap = (c: CandidateSession) =>
    Math.abs((c.session.durationMin || 0) * 60 - activity.durationInSeconds);
  return [...candidates].sort((a, b) => score(b) - score(a) || gap(a) - gap(b))[0];
}

// ─── Duplicates ───────────────────────────────────────────────────────────────

/** What the dedup needs from a log already saved on the run's day. */
export interface DayLog {
  id: string;
  sessionId?: string;
  sessionType?: string;
  actualDurationMin?: number;
  /** "garmin" for logs this import wrote. */
  provider?: string;
}

/** Same run when durations agree within this fraction. */
export const DUPLICATE_DURATION_TOLERANCE = 0.15;

const similarDuration = (a: number | undefined, b: number) =>
  typeof a === "number" && a > 0 && Math.abs(a - b) <= DUPLICATE_DURATION_TOLERANCE * Math.max(a, b);

export type ImportDecision =
  | { action: "create"; match: CandidateSession | null }
  | { action: "duplicate"; logId: string; reason: "same_session" | "similar_free_log" };

/**
 * Create a log, or skip it because the run is already logged.
 *
 * Strava/Tredict imports and manual logs store no activity id, so "already
 * logged" can only be inferred from the run's day:
 *  - a non-Garmin log of the same planned session → duplicate;
 *  - a non-Garmin cardio log with no session and a similar duration →
 *    duplicate (e.g. the same run imported from Strava as a free session).
 * Logs written by this import never count: Garmin runs are already deduped by
 * summaryId (the log id), so a second Garmin run on a session that a Garmin
 * run already fulfilled is a different run and becomes a free log.
 * Sessions not logged yet are preferred, so a double-session day fills both.
 */
export function decideImport(
  candidates: CandidateSession[],
  dayLogs: DayLog[],
  activity: GarminActivity,
  sentToGarmin: ReadonlySet<string>
): ImportDecision {
  const bySession = new Map<string, DayLog>();
  for (const l of dayLogs) if (l.sessionId && !bySession.has(l.sessionId)) bySession.set(l.sessionId, l);

  const open = candidates.filter((c) => !bySession.has(c.sessionId));
  let match = pickSession(open.length ? open : candidates, activity, sentToGarmin);
  if (match) {
    const logged = bySession.get(match.sessionId);
    if (logged && logged.provider !== "garmin") {
      return { action: "duplicate", logId: logged.id, reason: "same_session" };
    }
    if (logged) match = null;
  }

  const minutes = activityDurationMin(activity);
  const similar = dayLogs.find(
    (l) =>
      l.provider !== "garmin" &&
      !l.sessionId &&
      (l.sessionType ?? "cardio") === "cardio" &&
      similarDuration(l.actualDurationMin, minutes)
  );
  if (similar) return { action: "duplicate", logId: similar.id, reason: "similar_free_log" };

  return { action: "create", match };
}

// ─── The log ──────────────────────────────────────────────────────────────────

/** Placeholder RPE when the session has no valid target. */
export const DEFAULT_IMPORT_RPE = 5;

export type GarminLogData = Omit<WorkoutLog, "id" | "createdAt" | "date">;

/**
 * The log for an imported run. Garmin has no RPE: the planned target (or
 * DEFAULT_IMPORT_RPE) stands in, flagged `rpePending` until the athlete
 * confirms it. Mood/energy take the log form's neutral defaults. No undefined
 * values anywhere (the Admin SDK rejects them).
 */
export function buildGarminLog(
  activity: GarminActivity,
  match: CandidateSession | null,
  writtenBy: "athlete" | "coach"
): GarminLogData {
  const target = match?.session.targetRPE;
  const rpe =
    typeof target === "number" && target >= 1 && target <= 10 ? Math.round(target) : DEFAULT_IMPORT_RPE;

  const source: LogSource = { provider: "garmin", summaryId: activity.summaryId };
  if (activity.activityId) source.activityId = activity.activityId;
  if (activity.activityName) source.activityName = activity.activityName;
  if (activity.deviceName) source.deviceName = activity.deviceName;

  const cardio = activityToCardioLog(activity);
  return {
    ...(match
      ? {
          programId: match.programId,
          sessionRef: { sessionId: match.sessionId, dayOfWeek: match.session.dayOfWeek },
          plannedSession: match.session,
        }
      : {}),
    actualDurationMin: activityDurationMin(activity),
    perceivedRPE: rpe,
    rpePending: true,
    mood: 3,
    energyLevel: 3,
    notes: "",
    writtenBy,
    sessionType: match?.session.type ?? "cardio",
    ...(Object.keys(cardio).length > 0 ? { cardioLog: cardio } : {}),
    source,
  };
}
