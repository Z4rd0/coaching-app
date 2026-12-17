/**
 * Laps ↔ planned running steps. PURE (unit-tested in lap-matching.test.ts).
 *
 * When the athlete runs the workout we sent to Garmin, the watch closes a lap
 * at every step: warm-up, each rep, each recovery, cool-down. So the planned
 * session, expanded the same way (repeats unrolled), is the expected lap
 * sequence. Equal counts → one to one. Otherwise (stopped early, an extra lap
 * press, a skipped recovery) the two sequences are aligned on distance and
 * time; when too little of the plan lines up (e.g. 1 km auto-laps on a rep
 * session) nothing is matched rather than something invented.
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

type Move = "match" | "lap" | "step";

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

  // cost[i][j]: best cost aligning the first i laps with the first j steps.
  const n = laps.length;
  const m = steps.length;
  const cost: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const move: Move[][] = Array.from({ length: n + 1 }, () => new Array<Move>(m + 1).fill("match"));
  for (let i = 1; i <= n; i++) {
    cost[i][0] = i * GAP_COST;
    move[i][0] = "lap";
  }
  for (let j = 1; j <= m; j++) {
    cost[0][j] = cost[0][j - 1] + stepSkipCost(j, m);
    move[0][j] = "step";
  }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const options: [number, Move][] = [
        [cost[i - 1][j - 1] + fitCost(laps[i - 1], steps[j - 1]), "match"],
        [cost[i - 1][j] + GAP_COST, "lap"],
        [cost[i][j - 1] + stepSkipCost(j, m), "step"],
      ];
      options.sort((a, b) => a[0] - b[0]);
      cost[i][j] = options[0][0];
      move[i][j] = options[0][1];
    }
  }

  const assigned = new Map<number, PlannedLapStep>();
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const mv = move[i][j];
    if (mv === "match" && i > 0 && j > 0) {
      assigned.set(i - 1, steps[j - 1]);
      i--;
      j--;
    } else if (mv === "lap" && i > 0) i--;
    else j--;
  }

  if (assigned.size < MIN_MATCHED_SHARE * m) return { laps: strip, match: "none" };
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

/** The reps ("work" laps) at a glance. Null when no lap is a rep. */
export function repSummary(laps: Lap[]): RepSummary | null {
  const reps = laps.filter((l) => l.planned?.kind === "work");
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
