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
 * Garmin data must never be used to train or evaluate AI models, and is read by
 * Claude only with the athlete's separate consent (see garmin-consent.ts).
 */
import { normalizeSession } from "./segments";
import { garminWorkoutName, sessionDateISO, workoutSummary } from "./garmin-workout";
import { matchLapsToPlan } from "./lap-matching";
import { pacePer100m, sessionFitsSport, speedKmh, sportHint, sportOfGarminType } from "./activity-sport";
import type { ActivitySport, CardioLog, Cycle, Lap, LogSource, Session, WorkoutLog } from "@/types";

// ─── Push payload ─────────────────────────────────────────────────────────────

/** Summary types we accept on the activity webhook. All carry the activity
 *  summary; activityDetails nests it under `summary` and adds samples + laps,
 *  which we reduce to laps on arrival (see reduceActivityDetail). */
export const GARMIN_ACTIVITY_LIST_KEYS = ["activities", "manuallyUpdatedActivities", "activityDetails"] as const;
export type GarminActivityKind = (typeof GARMIN_ACTIVITY_LIST_KEYS)[number];

export interface PushedActivity {
  kind: GarminActivityKind;
  garminUserId: string;
  summaryId: string;
  /** The item as Garmin sent it; for activityDetails, reduced to the summary
   *  and the computed laps (raw samples can exceed a Firestore document). */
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
      if (!garminUserId || !summaryId) continue;
      out.push({ kind, garminUserId, summaryId, raw: kind === "activityDetails" ? reduceActivityDetail(raw) : raw });
    }
  }
  return out;
}

/** Firestore id of the inbox record. The kind is part of it: a manual edit on
 *  Garmin Connect may reuse the original summaryId and must not be mistaken
 *  for a redelivery. Slashes are not allowed in document ids. */
export const inboxDocId = (kind: GarminActivityKind, summaryId: string) =>
  `${kind}:${summaryId}`.replace(/\//g, "_");

/** One Garmin activity is one log, whichever list delivered it: the summary
 *  and its details have different summaryIds ("123" / "123-detail") but the
 *  same activityId. */
export const garminLogId = (a: { summaryId: string; activityId?: string }) =>
  `garmin_${a.activityId ?? a.summaryId.replace(/-detail$/, "")}`.replace(/\//g, "_");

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
  averageRunCadenceInStepsPerMinute?: number;
  maxRunCadenceInStepsPerMinute?: number;
  averageBikeCadenceInRoundsPerMinute?: number;
  maxBikeCadenceInRoundsPerMinute?: number;
  averageSwimCadenceInStrokesPerMinute?: number;
  totalElevationGainInMeters?: number;
  totalElevationLossInMeters?: number;
  deviceName?: string;
  isParent?: boolean;
  manual?: boolean;
  /** Computed from Activity Details samples (absent for plain summaries). */
  laps?: Lap[];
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
    averageRunCadenceInStepsPerMinute: num(raw.averageRunCadenceInStepsPerMinute),
    maxRunCadenceInStepsPerMinute: num(raw.maxRunCadenceInStepsPerMinute),
    averageBikeCadenceInRoundsPerMinute: num(raw.averageBikeCadenceInRoundsPerMinute),
    maxBikeCadenceInRoundsPerMinute: num(raw.maxBikeCadenceInRoundsPerMinute),
    averageSwimCadenceInStrokesPerMinute: num(raw.averageSwimCadenceInStrokesPerMinute),
    totalElevationGainInMeters: num(raw.totalElevationGainInMeters),
    totalElevationLossInMeters: num(raw.totalElevationLossInMeters),
    deviceName: str(raw.deviceName),
    isParent: bool(raw.isParent),
    manual: bool(raw.manual),
    laps: parseComputedLaps(raw.computedLaps, num(raw.averageRunCadenceInStepsPerMinute)),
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

/**
 * Garmin's samples count one foot only (~90) while the activity summary counts
 * both (~180). Laps are doubled when they sit at about half the summary, so
 * a device that already sends both feet is left alone.
 */
export function bothFeetCadence(laps: Lap[], activityCadence: number | undefined): Lap[] {
  let sum = 0;
  let sec = 0;
  for (const l of laps) {
    if (!l.avgCadence) continue;
    sum += l.avgCadence * l.elapsedSec;
    sec += l.elapsedSec;
  }
  if (!activityCadence || sec === 0) return laps;
  const ratio = activityCadence / (sum / sec);
  if (ratio < 1.7 || ratio > 2.3) return laps;
  return laps.map((l) => (l.avgCadence ? { ...l, avgCadence: l.avgCadence * 2 } : l));
}

/** Laps without a start (stored before it was recorded) get it from the laps
 *  before them: laps are contiguous in timer time. */
function withStarts(laps: Lap[]): Lap[] {
  let t = 0;
  return laps.map((l) => {
    const startSec = l.startSec ?? t;
    t = startSec + l.elapsedSec;
    return { ...l, startSec };
  });
}

/** Laps we computed and stored ourselves (reduceActivityDetail). */
function parseComputedLaps(v: unknown, activityCadence: number | undefined): Lap[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const laps = v.filter(
    (l): l is Lap =>
      isRecord(l) && typeof l.index === "number" && typeof l.distanceM === "number" && typeof l.elapsedSec === "number"
  );
  return laps.length > 0 ? bothFeetCadence(withStarts(laps), activityCadence) : undefined;
}

// ─── Laps (Activity Details) ──────────────────────────────────────────────────

interface Sample {
  t: number;
  dist?: number;
  timer?: number;
  hr?: number;
  cadence?: number;
  elev?: number;
}

function parseSamples(v: unknown): Sample[] {
  if (!Array.isArray(v)) return [];
  const out: Sample[] = [];
  for (const r of v) {
    if (!isRecord(r)) continue;
    const t = num(r.startTimeInSeconds);
    if (t === undefined) continue;
    out.push({
      t,
      dist: num(r.totalDistanceInMeters),
      timer: num(r.timerDurationInSeconds),
      hr: num(r.heartRate),
      // Each sport fills its own field.
      cadence: num(r.stepsPerMinute) ?? num(r.bikeCadenceInRPM) ?? num(r.swimCadenceInStrokesPerMinute),
      elev: num(r.elevationInMeters),
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Value of a cumulative series (distance, timer) at time t, linearly
 *  interpolated between the samples that carry it. */
function cumulativeAt(samples: Sample[], key: "dist" | "timer", t: number): number | undefined {
  const pts = samples.filter((s) => s[key] !== undefined);
  if (pts.length === 0) return undefined;
  if (t <= pts[0].t) return pts[0][key];
  for (let i = 1; i < pts.length; i++) {
    const b = pts[i];
    if (t <= b.t) {
      const a = pts[i - 1];
      const f = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
      return a[key]! + f * (b[key]! - a[key]!);
    }
  }
  return pts[pts.length - 1][key];
}

/** Time-weighted mean and max of a sampled value over [from, to). A sample's
 *  value holds until the next sample (Activity API). */
function weighted(samples: Sample[], key: "hr" | "cadence", from: number, to: number) {
  let sum = 0;
  let weight = 0;
  let max: number | undefined;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i][key];
    if (v === undefined || v <= 0) continue;
    const start = samples[i].t;
    const end = i + 1 < samples.length ? samples[i + 1].t : start + 1;
    const w = Math.min(end, to) - Math.max(start, from);
    if (w <= 0) continue;
    sum += v * w;
    weight += w;
    max = max === undefined ? v : Math.max(max, v);
  }
  return weight > 0 ? { avg: sum / weight, max: max! } : null;
}

/** Altitude is averaged over ± this many seconds… */
const ELEVATION_SMOOTH_SEC = 10;
/** …and a rise or fall smaller than this is sensor noise, not a hill. */
const ELEVATION_MIN_CHANGE_M = 2;

interface ElevationPoint {
  t: number;
  e: number;
}

/**
 * The altitude profile without noise: smoothed, then reduced to its turning
 * points, i.e. the highs and lows at least ELEVATION_MIN_CHANGE_M apart.
 * Done on the whole activity, not lap by lap, so a hill spanning two laps is
 * recognised and shared between them.
 */
function elevationProfile(samples: Sample[]): { smooth: ElevationPoint[]; turns: ElevationPoint[] } | null {
  const pts = samples.flatMap((s) => (s.elev === undefined ? [] : [{ t: s.t, e: s.elev }]));
  if (pts.length < 2) return null;

  const smooth: ElevationPoint[] = [];
  let lo = 0;
  let hi = 0;
  let sum = 0;
  for (const p of pts) {
    while (hi < pts.length && pts[hi].t <= p.t + ELEVATION_SMOOTH_SEC) sum += pts[hi++].e;
    while (pts[lo].t < p.t - ELEVATION_SMOOTH_SEC) sum -= pts[lo++].e;
    smooth.push({ t: p.t, e: sum / (hi - lo) });
  }

  const turns: ElevationPoint[] = [];
  let min = smooth[0];
  let max = smooth[0];
  let dir = 0; // 1 climbing, -1 descending, 0 not known yet
  for (const p of smooth) {
    if (p.e > max.e) max = p;
    if (p.e < min.e) min = p;
    if (dir >= 0 && max.e - p.e >= ELEVATION_MIN_CHANGE_M) {
      turns.push(max);
      dir = -1;
      min = p;
    } else if (dir <= 0 && p.e - min.e >= ELEVATION_MIN_CHANGE_M) {
      turns.push(min);
      dir = 1;
      max = p;
    }
  }
  if (dir !== 0) turns.push(dir > 0 ? max : min);
  return { smooth, turns };
}

/** Metres climbed and descended over [from, to]. */
function elevationBetween(profile: NonNullable<ReturnType<typeof elevationProfile>>, from: number, to: number) {
  const { smooth, turns } = profile;
  const at = (t: number) => {
    if (t <= smooth[0].t) return smooth[0].e;
    let a = 0;
    let b = smooth.length - 1;
    if (t >= smooth[b].t) return smooth[b].e;
    while (b - a > 1) {
      const mid = (a + b) >> 1;
      if (smooth[mid].t <= t) a = mid;
      else b = mid;
    }
    const [p, q] = [smooth[a], smooth[b]];
    return p.e + ((t - p.t) / (q.t - p.t)) * (q.e - p.e);
  };
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < turns.length; i++) {
    const start = Math.max(from, turns[i - 1].t);
    const stop = Math.min(to, turns[i].t);
    if (stop <= start) continue;
    const change = at(stop) - at(start);
    // Against the slope of this stretch = noise below the threshold.
    if (turns[i].e > turns[i - 1].e) gain += Math.max(0, change);
    else loss += Math.max(0, -change);
  }
  return { gain, loss };
}

const paceFromSecPerKm = (sec: number) => {
  const total = Math.round(sec);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/**
 * Laps (same shape as Strava's) from Activity Details: lap i runs from its
 * start to the next lap's start, the last one to the last sample. Distance
 * and moving time are differences of the cumulative series at the bounds
 * (timer time, so pauses don't count; clock time if the device gives none).
 * Fewer than two laps say nothing the totals don't: none are returned.
 */
export function lapsFromDetails(samplesRaw: unknown, lapsRaw: unknown): Lap[] {
  const starts = Array.isArray(lapsRaw)
    ? Array.from(
        new Set(lapsRaw.map((l) => (isRecord(l) ? num(l.startTimeInSeconds) : undefined)).filter((t): t is number => t !== undefined))
      ).sort((a, b) => a - b)
    : [];
  const samples = parseSamples(samplesRaw);
  if (starts.length < 2 || samples.length < 2) return [];
  const end = samples[samples.length - 1].t;
  const hasTimer = samples.some((s) => s.timer !== undefined);

  const zero = hasTimer ? 0 : samples[0].t;
  const elevation = elevationProfile(samples);
  const laps: Lap[] = [];
  for (let i = 0; i < starts.length; i++) {
    const from = starts[i];
    const to = i + 1 < starts.length ? starts[i + 1] : end;
    if (to <= from) continue;
    const d0 = cumulativeAt(samples, "dist", from);
    const d1 = cumulativeAt(samples, "dist", to);
    const distanceM = d0 !== undefined && d1 !== undefined ? Math.max(0, d1 - d0) : 0;
    const elapsed = hasTimer
      ? (cumulativeAt(samples, "timer", to) ?? 0) - (cumulativeAt(samples, "timer", from) ?? 0)
      : to - from;
    const elapsedSec = Math.max(0, Math.round(elapsed));
    const startSec = Math.max(0, Math.round((hasTimer ? cumulativeAt(samples, "timer", from) ?? 0 : from) - zero));
    const lap: Lap = { index: laps.length + 1, distanceM: Math.round(distanceM), elapsedSec, startSec };
    if (distanceM >= 10 && elapsedSec > 0) {
      const secPerKm = elapsedSec / (distanceM / 1000);
      if (secPerKm < 3600) lap.avgPaceMinPerKm = paceFromSecPerKm(secPerKm);
    }
    const hr = weighted(samples, "hr", from, to);
    if (hr) {
      lap.avgHR = Math.round(hr.avg);
      lap.maxHR = Math.round(hr.max);
    }
    const cad = weighted(samples, "cadence", from, to);
    if (cad) lap.avgCadence = Math.round(cad.avg);
    if (elevation) {
      const { gain, loss } = elevationBetween(elevation, from, to);
      lap.elevationGainM = Math.round(gain);
      lap.elevationLossM = Math.round(loss);
    }
    laps.push(lap);
  }
  return laps.length >= 2 ? laps : [];
}

/**
 * An activityDetails item reduced to what we keep: its summary flattened
 * (with the item's ids and userId) plus the laps computed from the samples.
 * GPS tracks and per-second samples are not stored.
 */
export function reduceActivityDetail(raw: Record<string, unknown>): Record<string, unknown> {
  const summary = isRecord(raw.summary) ? raw.summary : {};
  const out: Record<string, unknown> = { ...summary };
  for (const k of ["userId", "summaryId", "activityId"]) if (raw[k] !== undefined) out[k] = raw[k];
  // Coordinates are not needed for a training log.
  delete out.startingLatitudeInDegree;
  delete out.startingLongitudeInDegree;
  const laps = lapsFromDetails(raw.samples, raw.laps);
  if (laps.length > 0) out.computedLaps = laps;
  return out;
}

/** The sport of an activity we turn into a log, or undefined. A multisport
 *  parent is only a container: its legs arrive as activities of their own. */
export const importableSport = (a: GarminActivity): ActivitySport | undefined =>
  !a.isParent && a.durationInSeconds > 0 ? sportOfGarminType(a.activityType) : undefined;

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
  const sport = sportOfGarminType(a.activityType);
  const speed = a.averageSpeedInMetersPerSecond;
  if (speed && speed > 0) {
    if (sport === "cycling") c.avgSpeedKmh = speedKmh(speed);
    else if (sport === "swimming") c.avgPacePer100m = pacePer100m(speed);
    else if (sport === "running" || sport === "hiking") {
      const pace = speedToPaceString(speed);
      if (pace) c.avgPaceMinPerKm = pace;
    }
  }
  if (a.activeKilocalories) c.calories = Math.round(a.activeKilocalories);
  c.durationSec = Math.round(a.durationInSeconds);
  // 0 m is a real measure (a flat run), unlike a 0 bpm heart rate.
  if (a.totalElevationGainInMeters !== undefined) c.elevationGainM = Math.round(a.totalElevationGainInMeters);
  if (a.totalElevationLossInMeters !== undefined) c.elevationLossM = Math.round(a.totalElevationLossInMeters);
  const cadence =
    sport === "cycling"
      ? a.averageBikeCadenceInRoundsPerMinute
      : sport === "swimming"
        ? a.averageSwimCadenceInStrokesPerMinute
        : a.averageRunCadenceInStepsPerMinute;
  const maxCadence =
    sport === "cycling" ? a.maxBikeCadenceInRoundsPerMinute : sport === "swimming" ? undefined : a.maxRunCadenceInStepsPerMinute;
  if (cadence) c.avgCadence = Math.round(cadence);
  if (maxCadence) c.maxCadence = Math.round(maxCadence);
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

/** Endurance sessions of a program dated `date` that `sport` can fulfil. */
export function sessionsOn(
  program: { id: string; startDate?: string; sport?: string; cycles: Cycle[] },
  date: string,
  sport: ActivitySport
): CandidateSession[] {
  const out: CandidateSession[] = [];
  for (const cycle of program.cycles ?? [])
    for (const week of cycle.weeks ?? [])
      for (const session of week.sessions ?? []) {
        if (!session.id || session.type === "rest") continue;
        if (!normalizeSession(session).some((s) => s.kind === "endurance")) continue;
        if (!sessionFitsSport(session, program.sport, sport)) continue;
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
 * one sent to Garmin for that day, then the one whose title or Garmin
 * workout name is the activity name (the watch names the activity after the
 * workout it ran), then the closest
 * planned duration.
 */
export function pickSession(
  candidates: CandidateSession[],
  activity: GarminActivity,
  sentToGarmin: ReadonlySet<string>
): CandidateSession | null {
  if (candidates.length <= 1) return candidates[0] ?? null;
  const score = (c: CandidateSession) =>
    (sentToGarmin.has(c.sessionId) ? 2 : 0) +
    (sameText(c.session.title, activity.activityName) || sameText(garminWorkoutName(c.session), activity.activityName)
      ? 4
      : 0);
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
  distanceMeters?: number;
  title?: string;
  /** "garmin" for logs this import wrote. */
  provider?: string;
}

/** Same run when durations agree within this fraction. */
export const DUPLICATE_DURATION_TOLERANCE = 0.15;
/** Looser: typed distances are often rounded. */
export const DUPLICATE_DISTANCE_TOLERANCE = 0.25;

const similarDuration = (a: number | undefined, b: number) =>
  typeof a === "number" && a > 0 && Math.abs(a - b) <= DUPLICATE_DURATION_TOLERANCE * Math.max(a, b);

/** Could a hand-typed log be this activity, as far as sport and distance say?
 *  Keeps an hour's ride from being taken for the hour's run logged that day. */
function sameKind(l: DayLog, a: GarminActivity): boolean {
  const hint = sportHint(l.title);
  if (hint && hint !== sportOfGarminType(a.activityType)) return false;
  if (!l.distanceMeters || !a.distanceInMeters) return true;
  return (
    Math.abs(l.distanceMeters - a.distanceInMeters) <=
    DUPLICATE_DISTANCE_TOLERANCE * Math.max(l.distanceMeters, a.distanceInMeters)
  );
}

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
      similarDuration(l.actualDurationMin, minutes) &&
      sameKind(l, activity)
  );
  if (similar) return { action: "duplicate", logId: similar.id, reason: "similar_free_log" };

  return { action: "create", match };
}

// ─── The log ──────────────────────────────────────────────────────────────────

/** Placeholder RPE when the session has no valid target. */
export const DEFAULT_IMPORT_RPE = 5;

/** The session copied on the log. Untitled sessions get the work summary the
 *  watch showed ("3x10' @4:50-5:10 rec 2'"), so the log has a name. */
export function titledSession(session: Session): Session {
  if (session.title?.trim()) return session;
  const title = workoutSummary(session);
  return title ? { ...session, title } : session;
}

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
  const sport = sportOfGarminType(activity.activityType);
  return {
    ...(match
      ? {
          programId: match.programId,
          sessionRef: { sessionId: match.sessionId, dayOfWeek: match.session.dayOfWeek },
          plannedSession: titledSession(match.session),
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
    ...lapsForLog(activity.laps, match?.session, sport),
    ...(sport ? { activitySport: sport } : {}),
    source,
  };
}

/** Laps with their planned step, and how they were matched, ready to merge
 *  into a log. Empty when there are no laps. */
export function lapsForLog(
  laps: Lap[] | undefined,
  plannedSession: Session | undefined,
  sport?: ActivitySport
): { laps?: Lap[]; lapMatch?: "exact" | "aligned" } {
  if (!laps?.length) return {};
  const m = matchLapsToPlan(laps, plannedSession);
  // min/km means nothing on a bike or in the water, and would enter the
  // running bests: those laps keep distance and time, shown in their own unit.
  if (sport && sport !== "running" && sport !== "hiking") {
    m.laps = m.laps.map((l) => {
      const lap = { ...l };
      delete lap.avgPaceMinPerKm;
      return lap;
    });
  }
  return { laps: m.laps, ...(m.match === "none" ? {} : { lapMatch: m.match }) };
}
