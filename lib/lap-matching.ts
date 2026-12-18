/**
 * Laps ↔ planned running steps. PURE (unit-tested in lap-matching.test.ts).
 *
 * When the athlete runs the workout we sent to Garmin, the watch closes a lap
 * at every step: warm-up, each rep, each recovery, cool-down. So the planned
 * session, expanded the same way (repeats unrolled), is the expected lap
 * sequence. Equal counts → one to one. Otherwise (stopped early, a skipped
 * recovery) the two sequences are aligned on distance and time, and a step may
 * cover several consecutive laps: 1 km auto-laps split a 10' rep, and so does
 * a stray press of the lap button. When too little of the plan lines up (e.g.
 * only auto-laps on a rep session) nothing is matched rather than something
 * invented.
 */
import { normalizeSession } from "./segments";
import { parsePace } from "./garmin-workout";
import type { CardioIntervalStep, Lap, PlannedLapStep, Session } from "@/types";

// ─── Expected steps ───────────────────────────────────────────────────────────

const target = (s: CardioIntervalStep): PlannedLapStep["target"] => {
  const t: PlannedLapStep["target"] = {};
  if (s.distanceM && s.distanceM > 0) t.distanceM = s.distanceM;
  if (s.durationSec && s.durationSec > 0) t.durationSec = s.durationSec;
  if (s.targetPace?.trim()) t.pace = s.targetPace.trim();
  if (s.targetHR?.trim()) t.hr = s.targetHR.trim();
  if (s.untilHrBelow && s.untilHrBelow > 0) t.untilHrBelow = s.untilHrBelow;
  return t;
};

/** The running steps a session prescribes, in order, repeats unrolled.
 *  Mirrors sessionToGarminWorkout's expansion, but never refuses: a session
 *  the converter rejects can still be compared with what was run. */
export function plannedRunSteps(session: Session): PlannedLapStep[] {
  const segments = normalizeSession(session);
  const workable = segments.filter((s) => s.kind !== "note");
  const out: Omit<PlannedLapStep, "stepIndex">[] = [];

  for (const seg of segments) {
    if (seg.kind === "rest") {
      out.push({
        kind: "rest",
        label: seg.title?.trim() || "Pausa",
        segmentId: seg.id,
        target: seg.durationSec && seg.durationSec > 0 ? { durationSec: seg.durationSec } : {},
      });
      continue;
    }
    if (seg.kind !== "endurance") continue;
    const edge = seg.purpose === "warmup" ? "warmup" : seg.purpose === "cooldown" ? "cooldown" : null;
    const edgeLabel = edge === "warmup" ? "Riscaldamento" : edge === "cooldown" ? "Defaticamento" : null;

    if (seg.steps.length === 0) {
      if (workable.length === 1 && session.durationMin > 0) {
        out.push({
          kind: edge ?? "run",
          label: edgeLabel ?? (seg.title?.trim() || "Corsa"),
          segmentId: seg.id,
          target: { durationSec: Math.round(session.durationMin * 60) },
        });
      }
      continue;
    }

    for (const iv of seg.steps) {
      const reps = Number.isInteger(iv.reps) && iv.reps > 0 ? iv.reps : 1;
      for (let r = 1; r <= reps; r++) {
        const many = reps > 1;
        out.push({
          kind: edge ?? (many ? "work" : "run"),
          label: edgeLabel ?? (many ? `Ripetuta ${r}/${reps}` : iv.label?.trim() || seg.title?.trim() || "Corsa"),
          segmentId: seg.id,
          ...(many ? { rep: r, reps } : {}),
          target: target(iv.work),
        });
        if (iv.recovery) {
          out.push({
            kind: iv.recovery.kind === "stand" ? "rest" : "recovery",
            label: many ? `Recupero ${r}/${reps}` : "Recupero",
            segmentId: seg.id,
            ...(many ? { rep: r, reps } : {}),
            target: target(iv.recovery),
          });
        }
      }
    }
  }
  return out.map((s, stepIndex) => ({ ...s, stepIndex }));
}

// ─── Alignment ────────────────────────────────────────────────────────────────

/** Cost of matching a lap to a step, 0 (perfect) … 1 (unrelated). Steps that
 *  end on something we can't measure from the lap (open, HR) fit anything
 *  moderately well. */
export function fitCost(lap: Lap, step: PlannedLapStep): number {
  const t = step.target;
  if (t.untilHrBelow) return 0.3;
  if (t.distanceM) return Math.min(1, Math.abs(lap.distanceM - t.distanceM) / t.distanceM);
  if (t.durationSec) return Math.min(1, Math.abs(lap.elapsedSec - t.durationSec) / t.durationSec);
  return 0.3;
}

/** A lap left out of the plan, or a step not run, costs this much. Matching
 *  is preferred only while the lap is within ~45% of the step. */
const GAP_COST = 0.45;
/** Skipping an earlier step costs a hair more than a later one: identical
 *  reps make "skipped reps 1–2" and "stopped after rep 4" tie, and athletes
 *  cut sessions short far more often than they skip the start. */
const stepSkipCost = (j: number, m: number) => GAP_COST + 0.001 * (m - j);
/** Below this share of planned steps matched, the run wasn't the workout. */
export const MIN_MATCHED_SHARE = 0.6;

export type LapMatch = "exact" | "aligned" | "none";

/** Each lap after the first in one step costs a little, so laps are merged
 *  only to fit better; much more when the step's end can't be measured, or an
 *  open step would swallow everything after it. */
const MERGE_COST = 0.02;
const MERGE_COST_OPEN = 0.1;
/** Pace tells a rep from a warm-up of the same length. An easy step run at
 *  rep pace is probably a piece of the rep… */
const FAST_EASY_COST = 0.5;
/** …and a lap far from the rep's pace band is probably not the rep: 10% off
 *  costs 0.3, so a rep that went badly is still the rep. */
const PACE_MISS_WEIGHT = 3;
const PACE_MISS_MAX = 0.6;
/** Shorter laps have no meaningful pace of their own. */
const MIN_PACED_LAP_SEC = 20;

type Move = { kind: "lap" | "step" } | { kind: "match"; laps: number };

const secPerKm = (lap: Pick<Lap, "distanceM" | "elapsedSec">) =>
  lap.distanceM >= 10 && lap.elapsedSec > 0 ? lap.elapsedSec / (lap.distanceM / 1000) : null;

/** Consecutive laps as one: summed distance and time, time-weighted HR. */
export function mergeLaps(laps: Lap[]): Lap {
  if (laps.length === 1) return laps[0];
  const sum = (f: (l: Lap) => number) => laps.reduce((s, l) => s + f(l), 0);
  const mean = (f: (l: Lap) => number | undefined) => {
    const known = laps.filter((l) => f(l));
    const sec = known.reduce((s, l) => s + l.elapsedSec, 0);
    return sec > 0 ? Math.round(known.reduce((s, l) => s + f(l)! * l.elapsedSec, 0) / sec) : undefined;
  };
  const out: Lap = {
    index: laps[0].index,
    distanceM: sum((l) => l.distanceM),
    elapsedSec: sum((l) => l.elapsedSec),
  };
  const pace = secPerKm(out);
  if (pace !== null && Math.round(pace) < 3600) out.avgPaceMinPerKm = clock(Math.round(pace));
  const hr = mean((l) => l.avgHR);
  if (hr) out.avgHR = hr;
  const max = Math.max(0, ...laps.map((l) => l.maxHR ?? 0));
  if (max) out.maxHR = max;
  const cadence = mean((l) => l.avgCadence);
  if (cadence) out.avgCadence = cadence;
  if (laps[0].startSec !== undefined) out.startSec = laps[0].startSec;
  if (laps[0].planned) out.planned = laps[0].planned;
  return out;
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

/** Laps grouped by the planned step they ran; a lap out of the plan is alone. */
export function groupLaps(laps: Lap[]): Lap[][] {
  const groups: Lap[][] = [];
  for (const lap of laps) {
    const last = groups[groups.length - 1];
    if (lap.planned && last?.[0].planned?.stepIndex === lap.planned.stepIndex) last.push(lap);
    else groups.push([lap]);
  }
  return groups;
}

/**
 * Laps with `planned` filled where they correspond to a planned step.
 * Equal counts are matched one to one (the watch followed the workout);
 * otherwise an edit-distance alignment on fitCost decides.
 */
export function matchLapsToPlan(laps: Lap[], session: Session | undefined): { laps: Lap[]; match: LapMatch } {
  const steps = session ? plannedRunSteps(session) : [];
  const strip = laps.map((l) => {
    const copy = { ...l };
    delete copy.planned;
    return copy;
  });
  if (steps.length < 2 || laps.length < 2) return { laps: strip, match: "none" };

  // Same count and laps that look like their steps: the watch ran the
  // workout. (Same count by coincidence, e.g. 1 km auto-laps, fails the fit.)
  if (laps.length === steps.length) {
    const avg = laps.reduce((s, l, i) => s + fitCost(l, steps[i]), 0) / laps.length;
    if (avg <= GAP_COST) {
      return { laps: strip.map((l, i) => ({ ...l, planned: steps[i] })), match: "exact" };
    }
  }

  // Slowest pace still inside the plan's reps, to recognise a "recovery" that
  // was really run at rep pace.
  const repPaces = steps.flatMap((st) => (st.kind === "work" && st.target.pace ? parsePace(st.target.pace)?.slowSec ?? [] : []));
  const repSlowest = repPaces.length > 0 ? Math.max(...repPaces) : null;
  const matchCost = (merged: Lap, parts: Lap[], step: PlannedLapStep): number => {
    const open = !step.target.distanceM && (!step.target.durationSec || !!step.target.untilHrBelow);
    const easy = step.kind !== "work" && step.kind !== "run" && !step.target.pace;
    const pace = secPerKm(merged);
    const tooFast = easy && repSlowest !== null && pace !== null && pace <= repSlowest;
    const band = step.target.pace ? parsePace(step.target.pace) : null;
    const off = (p: number | null) =>
      band && p !== null ? Math.max(0, band.fastSec - p, p - band.slowSec) / band.slowSec : 0;
    // Every piece must fit, not only the average: otherwise a short rep takes
    // in the jog that follows it to reach its planned duration.
    const miss = Math.max(
      off(pace),
      ...(parts.length > 1 ? parts.filter((l) => l.elapsedSec >= MIN_PACED_LAP_SEC).map((l) => off(secPerKm(l))) : [])
    );
    return (
      Math.min(1, fitCost(merged, step) + (tooFast ? FAST_EASY_COST : 0) + Math.min(PACE_MISS_MAX, miss * PACE_MISS_WEIGHT)) +
      (parts.length - 1) * (open ? MERGE_COST_OPEN : MERGE_COST)
    );
  };

  // cost[i][j]: best cost aligning the first i laps with the first j steps.
  const n = laps.length;
  const m = steps.length;
  const cost: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const move: Move[][] = Array.from({ length: n + 1 }, () => new Array<Move>(m + 1).fill({ kind: "step" }));
  for (let i = 1; i <= n; i++) {
    cost[i][0] = i * GAP_COST;
    move[i][0] = { kind: "lap" };
  }
  for (let j = 1; j <= m; j++) cost[0][j] = cost[0][j - 1] + stepSkipCost(j, m);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      let best = Infinity;
      let chosen: Move = { kind: "step" };
      const consider = (c: number, mv: Move) => {
        if (c < best) {
          best = c;
          chosen = mv;
        }
      };
      let distanceM = 0;
      let elapsedSec = 0;
      for (let k = 1; k <= i; k++) {
        distanceM += laps[i - k].distanceM;
        elapsedSec += laps[i - k].elapsedSec;
        consider(
          cost[i - k][j - 1] + matchCost({ index: 0, distanceM, elapsedSec }, laps.slice(i - k, i), steps[j - 1]),
          { kind: "match", laps: k }
        );
      }
      consider(cost[i - 1][j] + GAP_COST, { kind: "lap" });
      consider(cost[i][j - 1] + stepSkipCost(j, m), { kind: "step" });
      cost[i][j] = best;
      move[i][j] = chosen;
    }
  }

  const assigned = new Map<number, PlannedLapStep>();
  const matched = new Set<number>();
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const mv = move[i][j];
    if (mv.kind === "match") {
      for (let k = 1; k <= mv.laps; k++) assigned.set(i - k, steps[j - 1]);
      matched.add(j - 1);
      i -= mv.laps;
      j--;
    } else if (mv.kind === "lap") i--;
    else j--;
  }

  // Auto-laps alone can be merged into rep-sized pieces, but then no lap ever
  // falls on a recovery: without those the watch did not run the workout.
  const reps = steps.filter((st) => st.kind === "work" && matched.has(st.stepIndex)).map((st) => st.stepIndex);
  const between = steps.filter(
    (st) => (st.kind === "recovery" || st.kind === "rest") && st.stepIndex > reps[0] && st.stepIndex < reps[reps.length - 1]
  );
  const recovered = between.filter((st) => matched.has(st.stepIndex)).length;

  if (matched.size < MIN_MATCHED_SHARE * m || recovered < between.length / 2) {
    return { laps: strip, match: "none" };
  }
  return {
    laps: strip.map((l, i) => {
      const planned = assigned.get(i);
      return planned ? { ...l, planned } : l;
    }),
    match: "aligned",
  };
}

// ─── Presentation helpers ─────────────────────────────────────────────────────

function fmtSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s ? `${m}'${String(s).padStart(2, "0")}"` : `${m}'`;
}

/** "1000 m @ 4:00/km", "3' · Z2", "fino a FC < 130"… */
export function targetText(step: PlannedLapStep): string {
  const t = step.target;
  const parts: string[] = [];
  // Metres up to 2 km: reps are written "1000", "1600" by coaches.
  if (t.distanceM) parts.push(t.distanceM >= 2000 ? `${(t.distanceM / 1000).toLocaleString("it-IT")} km` : `${t.distanceM} m`);
  if (t.durationSec) parts.push(fmtSec(t.durationSec));
  if (t.untilHrBelow) parts.push(`fino a FC < ${t.untilHrBelow}`);
  let s = parts.join(" · ");
  if (t.pace) s += `${s ? " " : ""}@ ${t.pace.replace(/\s*(min)?\s*\/\s*km$/i, "")}/km`;
  if (t.hr) s += `${s ? " · " : ""}FC ${t.hr}`;
  return s;
}

/** "m:ss" → seconds, or null. */
export function paceToSec(pace: string | undefined): number | null {
  const m = pace?.match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Lap pace against the planned pace band ("ok" inside it). Undefined when
 *  either side is missing or unreadable. */
export function paceVerdict(lap: Lap): "ok" | "fast" | "slow" | undefined {
  const planned = lap.planned?.target.pace;
  const actual = paceToSec(lap.avgPaceMinPerKm);
  if (!planned || actual === null) return undefined;
  const band = parsePace(planned);
  if (!band) return undefined;
  if (actual < band.fastSec) return "fast";
  if (actual > band.slowSec) return "slow";
  return "ok";
}

export interface RepSummary {
  done: number;
  planned: number;
  /** Mean pace over the reps' total distance and time, "m:ss". */
  avgPace?: string;
  avgHR?: number;
  inTarget: number;
  withTarget: number;
}

/** The reps at a glance, each counted once however many laps split it. Null
 *  when no lap is a rep. */
export function repSummary(laps: Lap[]): RepSummary | null {
  const reps = groupLaps(laps)
    .filter((g) => g[0].planned?.kind === "work")
    .map(mergeLaps);
  if (reps.length === 0) return null;
  const planned = reps[0].planned!.reps ?? reps.length;
  const dist = reps.reduce((s, l) => s + l.distanceM, 0);
  const time = reps.reduce((s, l) => s + l.elapsedSec, 0);
  const withHR = reps.filter((l) => l.avgHR);
  const hrTime = withHR.reduce((s, l) => s + l.elapsedSec, 0);
  const verdicts = reps.map(paceVerdict).filter((v) => v !== undefined);
  const out: RepSummary = {
    done: reps.length,
    planned: Math.max(planned, reps.length),
    inTarget: verdicts.filter((v) => v === "ok").length,
    withTarget: verdicts.length,
  };
  if (dist >= 10 && time > 0) {
    const sec = Math.round(time / (dist / 1000));
    if (sec < 3600) out.avgPace = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  }
  if (hrTime > 0) out.avgHR = Math.round(withHR.reduce((s, l) => s + l.avgHR! * l.elapsedSec, 0) / hrTime);
  return out;
}
