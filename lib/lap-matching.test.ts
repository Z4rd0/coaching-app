import { describe, it, expect } from "vitest";
import type { EnduranceSegment, Lap, Segment, Session } from "@/types";
import {
  fitCost,
  groupLaps,
  matchLapsToPlan,
  mergeLaps,
  paceToSec,
  paceVerdict,
  plannedRunSteps,
  repSummary,
  targetText,
} from "@/lib/lap-matching";

function session(segments: Segment[], extra: Partial<Session> = {}): Session {
  return {
    id: "s1",
    dayOfWeek: 1,
    type: "cardio",
    sport: "running",
    title: "Ripetute",
    exercises: [],
    targetRPE: 7,
    durationMin: 60,
    notes: "",
    segments,
    ...extra,
  };
}

const endurance = (id: string, p: Partial<EnduranceSegment>): EnduranceSegment => ({
  id,
  kind: "endurance",
  format: "intervals",
  steps: [],
  ...p,
});

/** 15' warm-up, 6 × (1000 m @ 4:00/km, 90" jog), 10' cool-down. */
const reps6 = session([
  endurance("wu", { purpose: "warmup", format: "continuous", steps: [{ reps: 1, work: { durationSec: 900 } }] }),
  endurance("main", {
    steps: [{ reps: 6, work: { distanceM: 1000, targetPace: "4:00/km" }, recovery: { durationSec: 90, kind: "jog" } }],
  }),
  endurance("cd", { purpose: "cooldown", format: "continuous", steps: [{ reps: 1, work: { durationSec: 600 } }] }),
]);

const lap = (index: number, distanceM: number, elapsedSec: number, extra: Partial<Lap> = {}): Lap => ({
  index,
  distanceM,
  elapsedSec,
  ...extra,
});

const pace = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
const REP_TIMES = [238, 239, 240, 240, 241, 242];

/** What the watch records running reps6 as planned. */
function laps6(): Lap[] {
  const out: Lap[] = [lap(1, 3000, 900)];
  REP_TIMES.forEach((t, r) => {
    out.push(lap(out.length + 1, 1000, t, { avgPaceMinPerKm: pace(t), avgHR: 160 + r }));
    out.push(lap(out.length + 1, 230, 90, { avgHR: 130 }));
  });
  out.push(lap(out.length + 1, 1900, 600));
  return out;
}

describe("plannedRunSteps", () => {
  it("unrolls repeats into rep and recovery steps with targets", () => {
    const steps = plannedRunSteps(reps6);
    expect(steps).toHaveLength(14);
    expect(steps[0]).toMatchObject({ stepIndex: 0, kind: "warmup", label: "Riscaldamento", target: { durationSec: 900 } });
    expect(steps[1]).toMatchObject({
      kind: "work",
      label: "Ripetuta 1/6",
      rep: 1,
      reps: 6,
      segmentId: "main",
      target: { distanceM: 1000, pace: "4:00/km" },
    });
    expect(steps[2]).toMatchObject({ kind: "recovery", label: "Recupero 1/6", target: { durationSec: 90 } });
    expect(steps[12]).toMatchObject({ label: "Recupero 6/6" });
    expect(steps[13]).toMatchObject({ kind: "cooldown", label: "Defaticamento" });
  });

  it("turns a plain continuous run into one step from the session duration", () => {
    const easy = session([endurance("e", { format: "continuous" })], { durationMin: 45 });
    expect(plannedRunSteps(easy)).toEqual([
      { stepIndex: 0, kind: "run", label: "Corsa", segmentId: "e", target: { durationSec: 2700 } },
    ]);
  });

  it("keeps rest segments and standing recoveries as rest", () => {
    const s = session([
      endurance("a", { steps: [{ reps: 2, work: { distanceM: 400 }, recovery: { durationSec: 60, kind: "stand" } }] }),
      { id: "r", kind: "rest", durationSec: 180 },
    ]);
    expect(plannedRunSteps(s).map((x) => x.kind)).toEqual(["work", "rest", "work", "rest", "rest"]);
  });
});

describe("fitCost", () => {
  const step = plannedRunSteps(reps6)[1];
  it("is the relative distance error, capped at 1", () => {
    expect(fitCost(lap(1, 1000, 240), step)).toBe(0);
    expect(fitCost(lap(1, 900, 240), step)).toBeCloseTo(0.1);
    expect(fitCost(lap(1, 5000, 240), step)).toBe(1);
  });
});

describe("matchLapsToPlan", () => {
  it("matches one to one when the watch ran the workout", () => {
    const { laps, match } = matchLapsToPlan(laps6(), reps6);
    expect(match).toBe("exact");
    expect(laps.map((l) => l.planned?.label)).toEqual([
      "Riscaldamento",
      "Ripetuta 1/6",
      "Recupero 1/6",
      "Ripetuta 2/6",
      "Recupero 2/6",
      "Ripetuta 3/6",
      "Recupero 3/6",
      "Ripetuta 4/6",
      "Recupero 4/6",
      "Ripetuta 5/6",
      "Recupero 5/6",
      "Ripetuta 6/6",
      "Recupero 6/6",
      "Defaticamento",
    ]);
  });

  it("aligns when the athlete stopped after rep 4 and went home", () => {
    const stopped = [...laps6().slice(0, 8), lap(9, 2000, 700)];
    const { laps, match } = matchLapsToPlan(stopped, reps6);
    expect(match).toBe("aligned");
    expect(laps.slice(0, 8).map((l) => l.planned?.label)).toEqual([
      "Riscaldamento",
      "Ripetuta 1/6",
      "Recupero 1/6",
      "Ripetuta 2/6",
      "Recupero 2/6",
      "Ripetuta 3/6",
      "Recupero 3/6",
      "Ripetuta 4/6",
    ]);
    expect(laps.filter((l) => l.planned?.kind === "work")).toHaveLength(4);
    // The jog home is matched to the cool-down.
    expect(laps[8].planned?.label).toBe("Defaticamento");
  });

  it("keeps both halves of a step split by an extra lap press", () => {
    const all = laps6();
    // Lap button pressed mid warm-up: the warm-up is split in two.
    const split = [lap(1, 1500, 450), lap(2, 1500, 450), ...all.slice(1)].map((l, i) => ({ ...l, index: i + 1 }));
    const { laps, match } = matchLapsToPlan(split, reps6);
    expect(match).toBe("aligned");
    expect(laps.slice(0, 2).map((l) => l.planned?.kind)).toEqual(["warmup", "warmup"]);
    expect(laps.filter((l) => l.planned?.kind === "work").map((l) => l.planned!.rep)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("matches nothing for 1 km auto-laps on a rep session", () => {
    const auto = Array.from({ length: 10 }, (_, i) => lap(i + 1, 1000, 300));
    const { laps, match } = matchLapsToPlan(auto, reps6);
    expect(match).toBe("none");
    expect(laps.every((l) => !l.planned)).toBe(true);
  });

  /** The 18 Dec 2026 run: 1 km auto-laps inside the reps, warm-up cut short,
   *  lap button pressed by mistake 2'36" into the last rep (the watch moved on
   *  to its 2' recovery while the athlete kept running). */
  const tenMinutes = session([
    endurance("wu", { purpose: "warmup", format: "continuous", steps: [{ reps: 1, work: { durationSec: 900 } }] }),
    endurance("main", {
      steps: [{ reps: 3, work: { durationSec: 600, targetPace: "4:50-5:10/km" }, recovery: { durationSec: 120, kind: "jog" } }],
    }),
    endurance("cd", { purpose: "cooldown", format: "continuous", steps: [{ reps: 1, work: { durationSec: 600 } }] }),
  ]);
  const realRun = (
    [
      [1005, 368, 123], [691, 245, 130], [1006, 297, 146], [995, 294, 150], [34, 10, 150], [276, 119, 134], [1003, 298, 146],
      [1002, 295, 152], [30, 8, 152], [255, 119, 136], [533, 156, 146], [435, 120, 159], [854, 255, 160], [148, 60, 146],
    ] as const
  ).map(([d, t, hr], i) => lap(i + 1, d, t, { avgHR: hr }));

  it("puts auto-laps and a mistaken lap press back into their rep", () => {
    const { laps, match } = matchLapsToPlan(realRun, tenMinutes);
    expect(match).toBe("aligned");
    const work = groupLaps(laps).filter((g) => g[0].planned?.kind === "work");
    expect(work.map((g) => g.map((l) => l.index))).toEqual([[3, 4, 5], [7, 8, 9], [11, 12, 13]]);
    expect(work.map(mergeLaps)).toMatchObject([
      { distanceM: 2035, elapsedSec: 601, avgPaceMinPerKm: "4:55", avgHR: 148 },
      { distanceM: 2035, elapsedSec: 601, avgPaceMinPerKm: "4:55", avgHR: 149 },
      { distanceM: 1822, elapsedSec: 531, avgPaceMinPerKm: "4:51", avgHR: 156 },
    ]);
    expect(repSummary(laps)).toMatchObject({ done: 3, planned: 3, inTarget: 3, withTarget: 3 });
  });

  it("matches nothing when that session has only auto-laps", () => {
    const auto = Array.from({ length: 8 }, (_, i) => lap(i + 1, 1000, 320));
    expect(matchLapsToPlan(auto, tenMinutes).match).toBe("none");
  });

  it("refuses a same-count coincidence that doesn't fit", () => {
    const auto = Array.from({ length: 14 }, (_, i) => lap(i + 1, 1000, 300));
    expect(matchLapsToPlan(auto, reps6).match).not.toBe("exact");
  });

  it("does nothing without a plan, and strips stale matches", () => {
    const stale = laps6().map((l) => ({ ...l, planned: plannedRunSteps(reps6)[0] }));
    const { laps, match } = matchLapsToPlan(stale, undefined);
    expect(match).toBe("none");
    expect(laps.every((l) => !("planned" in l))).toBe(true);
  });
});

describe("presentation", () => {
  const [, rep1, rec1] = matchLapsToPlan(laps6(), reps6).laps;

  it("describes targets", () => {
    expect(targetText(rep1.planned!)).toBe("1000 m @ 4:00/km");
    expect(targetText(rec1.planned!)).toBe("1'30\"");
    expect(
      targetText({ stepIndex: 0, kind: "recovery", label: "R", target: { untilHrBelow: 130, hr: "Z1" } })
    ).toBe("fino a FC < 130 · FC Z1");
    expect(targetText({ stepIndex: 0, kind: "run", label: "C", target: { distanceM: 1500 } })).toBe("1500 m");
    expect(targetText({ stepIndex: 0, kind: "run", label: "C", target: { distanceM: 2500 } })).toBe("2,5 km");
  });

  it("judges lap pace against the planned band (±5 s)", () => {
    expect(paceToSec("3:58")).toBe(238);
    expect(paceVerdict({ ...rep1, avgPaceMinPerKm: "3:58" })).toBe("ok");
    expect(paceVerdict({ ...rep1, avgPaceMinPerKm: "4:06" })).toBe("slow");
    expect(paceVerdict({ ...rep1, avgPaceMinPerKm: "3:50" })).toBe("fast");
    expect(paceVerdict(rec1)).toBeUndefined();
  });

  it("summarizes the reps", () => {
    const laps = matchLapsToPlan(laps6(), reps6).laps;
    const r = repSummary(laps)!;
    expect(r).toEqual({ done: 6, planned: 6, avgPace: "4:00", avgHR: 163, inTarget: 6, withTarget: 6 });
    expect(repSummary([lap(1, 1000, 300)])).toBeNull();
  });
});
