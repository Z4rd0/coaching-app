/**
 * Session → Garmin Training API V2 workout (single sport, RUNNING).
 *
 * PURE: no I/O, no clock, no randomness — safe on client and server, and the
 * fingerprint below is computed identically on both sides, so the coach UI can
 * tell "changed since it was sent" without a server round trip.
 *
 * All-or-nothing: if any part of the session can't be expressed as a Garmin
 * running workout the result is `{ ok: false, errors }` listing EVERY problem,
 * and nothing is sent. A partial workout on the athlete's watch is worse than
 * none.
 *
 * Wording is not a reason to refuse: a pace or heart rate we can't read, or a
 * run described only in words, goes to the watch as written, in the step's
 * text, with no numeric target. `warnings` says where that happened. We never
 * guess a number.
 *
 * Mapping (see GARMIN_INTEGRAZIONE.md):
 *  - each EnduranceSegment → its CardioInterval[] in order
 *  - reps > 1 → WorkoutRepeatStep (REPEAT_UNTIL_STEPS_CMPLT) with [work, recovery]
 *  - distanceM → DISTANCE (m), durationSec → TIME (s), neither → OPEN (lap key)
 *  - targetPace → PACE as speed in m/s; targetHR → HEART_RATE zone or bpm range
 *  - RestSegment → REST step; NoteSegment → workout description
 *  - strength / conditioning segments → error
 */
import type {
  CardioInterval,
  CardioIntervalStep,
  Cycle,
  EnduranceSegment,
  Segment,
  SegmentPurpose,
  Session,
} from "@/types";
import { normalizeSession } from "./segments";
import { fromLocalISODate, isValidLocalISODate, toLocalISODate } from "./dates";

// ─── Garmin payload types (only the fields we send) ───────────────────────────

export type GarminIntensity = "REST" | "WARMUP" | "COOLDOWN" | "RECOVERY" | "ACTIVE" | "INTERVAL";

export interface GarminWorkoutStep {
  type: "WorkoutStep";
  stepOrder: number;
  intensity: GarminIntensity;
  description: string | null;
  durationType: "TIME" | "DISTANCE" | "OPEN" | "HR_LESS_THAN";
  durationValue: number | null;
  durationValueType: "METER" | null;
  targetType: "OPEN" | "PACE" | "HEART_RATE";
  targetValue: number | null;
  targetValueLow: number | null;
  targetValueHigh: number | null;
  targetValueType: null;
}

export interface GarminRepeatStep {
  type: "WorkoutRepeatStep";
  stepOrder: number;
  repeatType: "REPEAT_UNTIL_STEPS_CMPLT";
  repeatValue: number;
  skipLastRestStep: boolean;
  steps: GarminWorkoutStep[];
}

export type GarminStep = GarminWorkoutStep | GarminRepeatStep;

export interface GarminWorkout {
  /** Required by Garmin on update only (from the create response). */
  ownerId?: number;
  workoutName: string;
  description: string | null;
  sport: "RUNNING";
  workoutProvider: string;
  workoutSourceId: string;
  isSessionTransitionEnabled: false;
  segments: [
    {
      segmentOrder: 1;
      sport: "RUNNING";
      poolLength: null;
      poolLengthUnit: null;
      steps: GarminStep[];
    },
  ];
}

export type ConversionResult =
  | {
      ok: true;
      workout: GarminWorkout;
      stepCount: number;
      /** Parts sent as text because they couldn't be read as a target. */
      warnings: string[];
    }
  | { ok: false; errors: string[] };

// ─── Limits ───────────────────────────────────────────────────────────────────

/** Single-sport workouts: max 100 steps (Training API V2 §3.1). Repeat blocks
 *  are counted too — conservative, so we never get a 400 at the limit. */
export const GARMIN_MAX_STEPS = 100;
export const GARMIN_PROVIDER = "Coaching App"; // ≤ 20 chars
const WORKOUT_NAME_MAX = 80;
const WORKOUT_DESCRIPTION_MAX = 1024;
const STEP_DESCRIPTION_MAX = 512;
/** A single target pace becomes a band of ± this many seconds per km. */
export const PACE_TOLERANCE_SEC = 5;
/** A single target bpm becomes a band of ± this many beats. */
export const HR_TOLERANCE_BPM = 3;

// ─── Parsers ──────────────────────────────────────────────────────────────────

export interface PaceRange {
  /** Seconds per km — `slowSec` ≥ `fastSec`. */
  slowSec: number;
  fastSec: number;
}

/** "4:00", "4'00\"", "4.00", "4,00", "4'" → seconds. */
function parseMinSec(s: string): number | null {
  const m = s.trim().match(/^(\d{1,2})\s*(?:[:'’′.,]\s*(\d{2})\s*(?:"|”|″|''|’’)?|['’′])$/);
  if (!m) return null;
  const sec = Number(m[2] ?? 0);
  if (sec >= 60) return null;
  const total = Number(m[1]) * 60 + sec;
  return total > 0 ? total : null;
}

/** Between two values: "-" and its look-alikes, "÷", "a", or "/". */
const RANGE_SEPARATOR = /\s*[-‐‑–—−÷/]\s*|\s+(?:a|to)\s+/;
/** Words that only say "about", dropped before reading a value. */
const ABOUT = /^(?:circa|ca\.?|~|≈|@)\s*/;

/**
 * Running pace per km: "4:00/km", "4:00 min/km", "4:00-4:10/km", "4:00",
 * "4'00\"/km - 4'10\"/km", "circa 4:00 al km".
 * Returns null for anything else — including other units ("/100m", "/mi"),
 * which are not running paces we can convert, and one-sided limits ("sotto
 * 5:00"), which people use for both faster and slower.
 */
export function parsePace(raw: string): PaceRange | null {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(ABOUT, "")
    .replace(/\s*(?:min\s*)?(?:\/|\bal\s|\ba\s)\s*km\b\.?/g, "")
    .trim();
  const parts = s.split(RANGE_SEPARATOR);
  if (parts.length > 2) return null;
  const secs = parts.map(parseMinSec);
  if (secs.some((v) => v == null)) return null;
  const [a, b] = secs as number[];
  if (b == null) {
    return { slowSec: a + PACE_TOLERANCE_SEC, fastSec: Math.max(1, a - PACE_TOLERANCE_SEC) };
  }
  return { slowSec: Math.max(a, b), fastSec: Math.min(a, b) };
}

/** Seconds per km → metres per second. */
export const paceToSpeed = (secPerKm: number) => 1000 / secPerKm;

export type HeartRateTarget = { zone: number } | { low: number; high: number };

/** The open end of "≤155" and "≥150": far enough never to beep. */
const HR_FLOOR = 60;
const HR_CEILING = 220;

/**
 * "Z4", "zona 4", "165-170", "165 bpm", "FC 125-132", "≤155", "max 155",
 * "≥150", "Z2 (135-147 bpm)" (the bpm win). Zones 1–5 are the athlete's own.
 * Null for what Garmin can't express: two zones, percentages, words.
 */
export function parseHeartRate(raw: string): HeartRateTarget | null {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/^(?:fc|hr)\b\.?:?\s*/, "")
    .replace(ABOUT, "")
    .replace(/\s*(?:bpm|battiti)\b\.?/g, "")
    .trim();

  const both = s.match(/^([^()]+)\(([^()]+)\)$/);
  if (both) {
    const outer = parseHeartRate(both[1]);
    const inner = parseHeartRate(both[2]);
    return inner && !("zone" in inner) ? inner : outer;
  }
  const zone = s.match(/^z(?:ona|one)?\s*([1-5])$/);
  if (zone) return { zone: Number(zone[1]) };

  const max = s.match(/^(?:≤|<=?|max\.?|massimo|sotto(?:\s+i)?|entro(?:\s+i)?|fino\s+a)\s*(\d{2,3})$/) ?? s.match(/^(\d{2,3})\s*max\.?$/);
  if (max) return hrRange(HR_FLOOR, Number(max[1]));
  const min = s.match(/^(?:≥|>=?|min\.?|minimo|sopra(?:\s+i)?|oltre(?:\s+i)?|almeno)\s*(\d{2,3})$/) ?? s.match(/^(\d{2,3})\s*min\.?$/);
  if (min) return hrRange(Number(min[1]), HR_CEILING);

  const parts = s.split(RANGE_SEPARATOR);
  if (!parts.every((p) => /^\d{2,3}$/.test(p))) return null;
  const [a, b] = parts.map(Number);
  if (parts.length === 2) return hrRange(Math.min(a, b), Math.max(a, b));
  if (parts.length === 1 && validBpm(a)) return { low: a - HR_TOLERANCE_BPM, high: a + HR_TOLERANCE_BPM };
  return null;
}

const hrRange = (low: number, high: number): HeartRateTarget | null =>
  validBpm(low) && validBpm(high) && low <= high ? { low, high } : null;

const validBpm = (v: number) => v >= 40 && v <= 230;

/** Free-text program sport that clearly means running. */
export function sportLooksLikeRunning(sport?: string): boolean {
  if (!sport) return false;
  return /\b(corsa|running|run|runner|trail|maratona|mezza|podismo|atletica|jogging|ultra)\b/i.test(
    sport
  );
}

// ─── Conversion ───────────────────────────────────────────────────────────────

const truncate = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1) + "…" : s);

const joinText = (...parts: (string | undefined | null)[]) =>
  parts
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(" — ");

function fmtDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}'${String(s).padStart(2, "0")}"` : `${m}'`;
}

interface Ctx {
  errors: string[];
  warnings: string[];
  order: number;
  paces: number; // how many pace targets were seen (for running detection)
}

type StepTarget = Pick<
  GarminWorkoutStep,
  "targetType" | "targetValue" | "targetValueLow" | "targetValueHigh"
>;

const OPEN_TARGET: StepTarget = {
  targetType: "OPEN",
  targetValue: null,
  targetValueLow: null,
  targetValueHigh: null,
};

const round3 = (n: number) => Math.round(n * 1000) / 1000;

function buildTarget(
  step: CardioIntervalStep,
  where: string,
  ctx: Ctx
): { target: StepTarget; note?: string } {
  let pace: PaceRange | null = null;
  let hr: HeartRateTarget | null = null;
  const unread: string[] = [];

  if (step.targetPace?.trim()) {
    pace = parsePace(step.targetPace);
    if (pace) ctx.paces++;
    else {
      unread.push(`Passo ${step.targetPace.trim()}`);
      ctx.warnings.push(`${where}: passo "${step.targetPace}" inviato come testo, senza avvisi sull'orologio (per averli scrivi es. 4:30/km)`);
    }
  }
  if (step.targetHR?.trim()) {
    hr = parseHeartRate(step.targetHR);
    if (!hr) {
      unread.push(`FC ${step.targetHR.trim()}`);
      ctx.warnings.push(`${where}: frequenza cardiaca "${step.targetHR}" inviata come testo, senza avvisi sull'orologio (per averli scrivi es. Z3, 150-160 o ≤155)`);
    }
  }

  if (pace) {
    return {
      target: {
        targetType: "PACE",
        targetValue: null,
        // Low = slower speed. Rounded so the payload (and its fingerprint) is stable.
        targetValueLow: round3(paceToSpeed(pace.slowSec)),
        targetValueHigh: round3(paceToSpeed(pace.fastSec)),
      },
      // Running has no secondary target: an HR cue alongside a pace goes in text.
      note: joinText(hr ? `FC ${step.targetHR!.trim()}` : undefined, ...unread),
    };
  }
  if (hr) {
    return {
      target:
        "zone" in hr
          ? { targetType: "HEART_RATE", targetValue: hr.zone, targetValueLow: null, targetValueHigh: null }
          : { targetType: "HEART_RATE", targetValue: null, targetValueLow: hr.low, targetValueHigh: hr.high },
      note: joinText(...unread),
    };
  }
  return { target: OPEN_TARGET, note: joinText(...unread) };
}

function buildStep(
  step: CardioIntervalStep,
  intensity: GarminIntensity,
  text: string,
  where: string,
  ctx: Ctx
): GarminWorkoutStep {
  const hasDist = step.distanceM != null && step.distanceM > 0;
  const hasTime = step.durationSec != null && step.durationSec > 0;
  if (step.distanceM != null && !hasDist) ctx.errors.push(`${where}: distanza non valida`);
  if (step.durationSec != null && !hasTime) ctx.errors.push(`${where}: durata non valida`);

  const hrStop = step.untilHrBelow;
  const hasHrStop = hrStop != null && Number.isFinite(hrStop) && validBpm(hrStop);
  if (hrStop != null && !hasHrStop) ctx.errors.push(`${where}: FC di fine step non valida (${hrStop})`);

  const { target, note } = buildTarget(step, where, ctx);
  // "Until HR < X" ends the step; a distance/time alongside it is only a guide.
  const extra = hasHrStop
    ? joinText(hasDist ? `max ${step.distanceM} m` : undefined, hasTime ? `max ${fmtDuration(step.durationSec!)}` : undefined)
    : hasDist && hasTime
      ? `circa ${fmtDuration(step.durationSec!)}`
      : undefined;
  const description = joinText(text, extra, note);

  return {
    type: "WorkoutStep",
    stepOrder: ++ctx.order,
    intensity,
    description: description ? truncate(description, STEP_DESCRIPTION_MAX) : null,
    durationType: hasHrStop ? "HR_LESS_THAN" : hasDist ? "DISTANCE" : hasTime ? "TIME" : "OPEN",
    durationValue: hasHrStop ? hrStop! : hasDist ? step.distanceM! : hasTime ? step.durationSec! : null,
    durationValueType: !hasHrStop && hasDist ? "METER" : null,
    ...target,
    targetValueType: null,
  };
}

function workIntensity(purpose: SegmentPurpose | undefined, repeated: boolean): GarminIntensity {
  if (purpose === "warmup") return "WARMUP";
  if (purpose === "cooldown") return "COOLDOWN";
  return repeated ? "INTERVAL" : "ACTIVE";
}

function intervalSteps(
  iv: CardioInterval,
  purpose: SegmentPurpose | undefined,
  leadText: string,
  where: string,
  ctx: Ctx
): GarminStep[] {
  if (!Number.isInteger(iv.reps) || iv.reps < 1) {
    ctx.errors.push(`${where}: numero di ripetute non valido (${iv.reps})`);
    return [];
  }
  const repeated = iv.reps > 1;
  const workText = joinText(leadText, iv.label, iv.notes);

  // The repeat container takes its stepOrder before its children, as in
  // Garmin's examples.
  const repeatOrder = repeated ? ++ctx.order : 0;
  const children: GarminWorkoutStep[] = [
    buildStep(iv.work, workIntensity(purpose, repeated), workText, `${where}, lavoro`, ctx),
  ];
  if (iv.recovery) {
    const recIntensity: GarminIntensity = iv.recovery.kind === "stand" ? "REST" : "RECOVERY";
    const recText =
      iv.recovery.kind === "walk" ? "Cammino" : iv.recovery.kind === "jog" ? "Corsa lenta" : "";
    children.push(buildStep(iv.recovery, recIntensity, recText, `${where}, recupero`, ctx));
  }
  if (!repeated) return children;
  return [
    {
      type: "WorkoutRepeatStep",
      stepOrder: repeatOrder,
      repeatType: "REPEAT_UNTIL_STEPS_CMPLT",
      repeatValue: iv.reps,
      skipLastRestStep: false,
      steps: children,
    },
  ];
}

function segmentLabel(seg: Segment, i: number): string {
  return `Blocco ${i + 1}${seg.title ? ` (${seg.title})` : ""}`;
}

const KIND_LABELS: Record<string, string> = {
  strength: "forza",
  conditioning: "circuito/condizionamento",
};

export interface ConversionOptions {
  /** Program.sport — free text; used to confirm this is a running session. */
  programSport?: string;
}

export function sessionToGarminWorkout(
  session: Session,
  opts: ConversionOptions = {}
): ConversionResult {
  const ctx: Ctx = { errors: [], warnings: [], order: 0, paces: 0 };
  const segments = normalizeSession(session);
  const steps: GarminStep[] = [];
  const notes: string[] = [];

  const workable = segments.filter((s) => s.kind !== "note");
  if (workable.length === 0) ctx.errors.push("La seduta non contiene blocchi da eseguire");

  segments.forEach((seg, i) => {
    const where = segmentLabel(seg, i);
    switch (seg.kind) {
      case "note": {
        const t = joinText(seg.title, seg.notes);
        if (t) notes.push(t);
        return;
      }
      case "rest": {
        const hasTime = seg.durationSec != null && seg.durationSec > 0;
        const text = joinText(seg.title, seg.notes);
        steps.push({
          type: "WorkoutStep",
          stepOrder: ++ctx.order,
          intensity: "REST",
          description: text ? truncate(text, STEP_DESCRIPTION_MAX) : null,
          durationType: hasTime ? "TIME" : "OPEN",
          durationValue: hasTime ? seg.durationSec! : null,
          durationValueType: null,
          ...OPEN_TARGET,
          targetValueType: null,
        });
        return;
      }
      case "endurance": {
        // Synthesized legacy segments copy the session's title/notes, which
        // already go in workoutName/description: don't repeat them per step.
        const lead = joinText(
          seg.title !== session.title ? seg.title : undefined,
          seg.notes !== session.notes ? seg.notes : undefined
        );
        if (seg.steps.length === 0) {
          // A plain continuous run ("45' facile") is common and unambiguous when
          // it's the whole session: one timed step from the session duration.
          if (workable.length === 1 && session.durationMin > 0) {
            steps.push(
              buildStep(
                { durationSec: Math.round(session.durationMin * 60) },
                workIntensity(seg.purpose, false),
                lead,
                where,
                ctx
              )
            );
          } else {
            // Described only in words: they go on the watch as they are, and
            // the step ends with the lap button.
            const text = lead || joinText(seg.title, seg.notes);
            if (!text) {
              ctx.errors.push(`${where}: il blocco è vuoto, scrivi cosa fare o aggiungi una durata`);
              return;
            }
            steps.push(buildStep({}, workIntensity(seg.purpose, false), text, where, ctx));
            ctx.warnings.push(`${where}: inviato come testo, il passo termina con il tasto Lap (per una guida completa aggiungi durata o distanza)`);
          }
          return;
        }
        seg.steps.forEach((iv, j) => {
          // The segment's title/notes ride on its first step only.
          steps.push(
            ...intervalSteps(iv, seg.purpose, j === 0 ? lead : "", `${where}, riga ${j + 1}`, ctx)
          );
        });
        return;
      }
      default:
        ctx.errors.push(
          `${where}: i blocchi di ${KIND_LABELS[seg.kind] ?? seg.kind} non si possono inviare come corsa Garmin`
        );
    }
  });

  if (session.sport !== "running" && !sportLooksLikeRunning(opts.programSport) && ctx.paces === 0) {
    ctx.errors.push(
      "Non risulta una seduta di corsa: imposta lo sport del programma (es. Corsa) o indica i passi in min/km"
    );
  }
  if (ctx.order > GARMIN_MAX_STEPS) {
    ctx.errors.push(`Troppi step per Garmin: ${ctx.order} (massimo ${GARMIN_MAX_STEPS})`);
  }
  if (ctx.errors.length) return { ok: false, errors: ctx.errors };

  // The title moves to the description when the name is the work summary.
  const name = garminWorkoutName(session);
  const title = session.title?.trim();
  const description = joinText(title && title !== name ? title : undefined, session.notes, ...notes);
  return {
    ok: true,
    stepCount: ctx.order,
    warnings: ctx.warnings,
    workout: {
      workoutName: name,
      description: description ? truncate(description, WORKOUT_DESCRIPTION_MAX) : null,
      sport: "RUNNING",
      workoutProvider: GARMIN_PROVIDER,
      workoutSourceId: GARMIN_PROVIDER,
      isSessionTransitionEnabled: false,
      segments: [
        {
          segmentOrder: 1,
          sport: "RUNNING",
          poolLength: null,
          poolLengthUnit: null,
          steps,
        },
      ],
    },
  };
}

// ─── Workout name ─────────────────────────────────────────────────────────────

/** "45'", "1'30\"", "400m", "1000m", "10km", "2,5km". */
function shortAmount(step: CardioIntervalStep): string {
  if (step.distanceM && step.distanceM > 0) {
    const d = step.distanceM;
    return d >= 2000 ? `${(d / 1000).toLocaleString("it-IT", { maximumFractionDigits: 2 })}km` : `${d}m`;
  }
  if (step.durationSec && step.durationSec > 0) return fmtDuration(Math.round(step.durationSec));
  return "";
}

/** "Z3", "150-160", "@4:00": what the step should feel like. */
function shortIntensity(step: CardioIntervalStep): string {
  const parts: string[] = [];
  if (step.targetHR?.trim()) {
    const hr = parseHeartRate(step.targetHR);
    parts.push(hr && "zone" in hr ? `Z${hr.zone}` : step.targetHR.trim());
  }
  if (step.targetPace?.trim()) parts.push(`@${step.targetPace.trim().replace(/\s*(min)?\s*\/\s*km$/i, "")}`);
  if (step.untilHrBelow) parts.push(`fino FC<${step.untilHrBelow}`);
  return parts.join(" ");
}

function shortStep(step: CardioIntervalStep): string {
  return [shortAmount(step), shortIntensity(step)].filter(Boolean).join(" ");
}

function shortInterval(iv: CardioInterval): string {
  const work = shortStep(iv.work);
  if (!work) return "";
  if (!(Number.isInteger(iv.reps) && iv.reps > 1)) return work;
  const rec = iv.recovery ? shortAmount(iv.recovery) : "";
  return `${iv.reps}x${work}${rec ? ` rec ${rec}` : ""}`;
}

/**
 * The work at a glance, for the watch: "45' Z2", "3x10' Z3 rec 2'",
 * "6x1000m @4:00 rec 1'30\"". Warm-up and cool-down are left out when there
 * is a main part. Empty when the session has nothing to summarize.
 */
export function workoutSummary(session: Session): string {
  const runs = normalizeSession(session).filter((s): s is EnduranceSegment => s.kind === "endurance");
  const describe = (segs: EnduranceSegment[]) =>
    segs.flatMap((seg) =>
      seg.steps.length === 0
        ? runs.length === 1 && session.durationMin > 0
          ? [`${Math.round(session.durationMin)}'`]
          : []
        : seg.steps.map(shortInterval).filter(Boolean)
    );
  const main = runs.filter((s) => s.purpose !== "warmup" && s.purpose !== "cooldown");
  return describe(main.length ? main : runs).join(" + ");
}

/** The name the watch shows: the work summary, else the session title. */
export function garminWorkoutName(session: Session): string {
  const name = workoutSummary(session) || session.title?.trim() || "Corsa";
  return name.length > WORKOUT_NAME_MAX ? `${name.slice(0, WORKOUT_NAME_MAX - 1)}…` : name;
}

// ─── Scheduling ───────────────────────────────────────────────────────────────

/**
 * The calendar day of a session, consistent with getScheduledSessionsForDate:
 * an explicit scheduledDate wins, otherwise startDate (Monday of week 1) +
 * absolute week index × 7 + dayOfWeek. Null when it can't be placed.
 */
export function sessionDateISO(
  program: { startDate?: string; cycles: Cycle[] },
  sessionId: string
): string | null {
  let weekIndex = 0;
  for (const cycle of program.cycles) {
    for (const week of cycle.weeks) {
      for (const session of week.sessions) {
        if (session.id !== sessionId) continue;
        if (session.scheduledDate) {
          return isValidLocalISODate(session.scheduledDate) ? session.scheduledDate : null;
        }
        if (!program.startDate || !isValidLocalISODate(program.startDate)) return null;
        const d = fromLocalISODate(program.startDate);
        d.setDate(d.getDate() + weekIndex * 7 + session.dayOfWeek);
        return toLocalISODate(d);
      }
      weekIndex++;
    }
  }
  return null;
}

/** Days ahead (today included) the automatic send covers. */
export const AUTO_SEND_DAYS = 7;

/**
 * The first day of the automatic send. The client's local "today" is trusted
 * only within a day of the server's UTC date (time zones span ±14h); otherwise
 * the server's date is used.
 */
export function autoSendFromDate(clientToday: unknown, now: Date): string {
  const utc = (offsetDays: number) => {
    const d = new Date(now.getTime() + offsetDays * 86_400_000);
    return d.toISOString().slice(0, 10);
  };
  const allowed = [utc(-1), utc(0), utc(1)];
  return typeof clientToday === "string" && isValidLocalISODate(clientToday) && allowed.includes(clientToday)
    ? clientToday
    : utc(0);
}

/**
 * Sessions to send automatically: endurance sessions with an id whose date
 * falls in [from, from + days - 1]. Strength-only sessions are left out
 * silently; an endurance session that can't be converted is still listed, so
 * the caller can report why it was not sent. Sorted by date.
 */
export function upcomingSessions(
  program: { startDate?: string; cycles: Cycle[] },
  from: string,
  days = AUTO_SEND_DAYS
): { sessionId: string; date: string }[] {
  if (!isValidLocalISODate(from) || days < 1) return [];
  const end = fromLocalISODate(from);
  end.setDate(end.getDate() + days - 1);
  const to = toLocalISODate(end);

  const out: { sessionId: string; date: string }[] = [];
  for (const cycle of program.cycles ?? [])
    for (const week of cycle.weeks ?? [])
      for (const session of week.sessions ?? []) {
        if (!session.id) continue;
        if (!normalizeSession(session).some((s) => s.kind === "endurance")) continue;
        const date = sessionDateISO(program, session.id);
        if (date && date >= from && date <= to) out.push({ sessionId: session.id, date });
      }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function findSession(program: { cycles: Cycle[] }, sessionId: string): Session | null {
  for (const cycle of program.cycles)
    for (const week of cycle.weeks)
      for (const session of week.sessions) if (session.id === sessionId) return session;
  return null;
}

// ─── Fingerprint ──────────────────────────────────────────────────────────────

/** FNV-1a over the exact payload + date: equal ⇔ nothing to resend. Not
 *  cryptographic — it only detects edits, and runs in the browser too. */
export function workoutFingerprint(workout: GarminWorkout, date: string): string {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { ownerId: _ownerId, ...payload } = workout;
  const s = JSON.stringify({ payload, date });
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

// ─── Sync record ──────────────────────────────────────────────────────────────

/** coaches/{c}/athletes/{a}/garminWorkouts/{sessionId} — written by the
 *  server only. Ids are saved as soon as Garmin returns them, so a failure
 *  between "create workout" and "schedule it" is resumed, never duplicated. */
export interface GarminWorkoutSync {
  programId: string;
  workoutId?: number | null;
  ownerId?: number | null;
  scheduleId?: number | null;
  /** Date the schedule was created for ("YYYY-MM-DD"). */
  date?: string | null;
  /** workoutFingerprint(workout, "") of the last payload Garmin accepted. */
  payloadFingerprint?: string | null;
  syncedAt?: number | null;
  /** Set while a push/remove is in flight (unix ms), to refuse a double click. */
  lockedAt?: number | null;
}

export type GarminSyncState = "not_sent" | "synced" | "outdated" | "incomplete";

/** What the coach button shows, from the record and the current session. */
export function garminSyncState(
  record: GarminWorkoutSync | null | undefined,
  current: { payloadFingerprint: string; date: string } | null
): GarminSyncState {
  if (!record?.workoutId) return "not_sent";
  if (!record.scheduleId) return "incomplete";
  if (!current) return "synced"; // can't compare (e.g. not convertible any more)
  return record.payloadFingerprint === current.payloadFingerprint && record.date === current.date
    ? "synced"
    : "outdated";
}
