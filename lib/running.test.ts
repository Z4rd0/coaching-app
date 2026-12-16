import { describe, it, expect } from "vitest";
import type { Session } from "@/types";
import {
  estimateRunSeconds,
  formatClock,
  formatDistance,
  newRunBlock,
  paceFields,
  paceTargetFrom,
  parseClock,
  parseDistance,
  parsePaceClock,
  runBlockKind,
  runningSegmentsFor,
  targetMode,
} from "@/lib/running";
import { serializeSessionForWrite, normalizeSession } from "@/lib/segments";
import { sessionToGarminWorkout } from "@/lib/garmin-workout";

describe("parseDistance / formatDistance", () => {
  it("reads metres, km and bare numbers", () => {
    expect(parseDistance("400")).toBe(400);
    expect(parseDistance("400 m")).toBe(400);
    expect(parseDistance("1,5 km")).toBe(1500);
    expect(parseDistance("10k")).toBe(10000);
    expect(parseDistance("10")).toBe(10000);
    expect(parseDistance("0.4km")).toBe(400);
    expect(parseDistance("abc")).toBeNull();
    expect(parseDistance("0")).toBeNull();
  });

  it("formats back in the unit a runner uses", () => {
    expect(formatDistance(400)).toBe("400 m");
    expect(formatDistance(1000)).toBe("1 km");
    expect(formatDistance(1500)).toBe("1,5 km");
    expect(formatDistance(21097)).toBe("21,1 km");
  });
});

describe("parseClock / formatClock", () => {
  it("reads minutes, m:ss, h:mm:ss and seconds", () => {
    expect(parseClock("30")).toBe(1800);
    expect(parseClock("1,5")).toBe(90);
    expect(parseClock("3:30")).toBe(210);
    expect(parseClock("1:05:00")).toBe(3900);
    expect(parseClock("45s")).toBe(45);
    expect(parseClock("12'")).toBe(720);
    expect(parseClock("3:75")).toBeNull();
    expect(parseClock("")).toBeNull();
  });

  it("formats as m:ss or h:mm:ss", () => {
    expect(formatClock(90)).toBe("1:30");
    expect(formatClock(1800)).toBe("30:00");
    expect(formatClock(3900)).toBe("1:05:00");
  });
});

describe("pace fields", () => {
  it("accepts m:ss, m'ss and m.ss within running paces", () => {
    expect(parsePaceClock("4:10")).toBe(250);
    expect(parsePaceClock("4'10")).toBe(250);
    expect(parsePaceClock("4.10")).toBe(250);
    expect(parsePaceClock("0:59")).toBeNull();
    expect(parsePaceClock("4:70")).toBeNull();
  });

  it("builds the stored target, fastest first", () => {
    expect(paceTargetFrom("4:15", "4:05")).toBe("4:05-4:15/km");
    expect(paceTargetFrom("4:10", "")).toBe("4:10/km");
    expect(paceTargetFrom("", "")).toBeUndefined();
  });

  it("splits a stored target back into the two fields", () => {
    expect(paceFields("4:05-4:15/km")).toEqual({ fast: "4:05", slow: "4:15" });
    expect(paceFields("4:10/km")).toEqual({ fast: "4:10", slow: "" });
    expect(paceFields(undefined)).toEqual({ fast: "", slow: "" });
  });

  it("shows one target per step, pace first", () => {
    expect(targetMode({ targetPace: "4:00/km", targetHR: "Z4" })).toBe("pace");
    expect(targetMode({ targetHR: "Z3" })).toBe("zone");
    expect(targetMode({ targetHR: "150-160" })).toBe("bpm");
    expect(targetMode({})).toBe("none");
  });
});

describe("running blocks", () => {
  const base: Session = {
    id: "s", dayOfWeek: 0, type: "cardio", title: "Corsa", exercises: [], targetRPE: 6, durationMin: 55, notes: "",
  };

  it("starts a new run from warm-up, 30' and cool-down", () => {
    const segs = runningSegmentsFor(base);
    expect(segs.map((s) => (s.kind === "endurance" ? runBlockKind(s) : s.kind))).toEqual([
      "warmup",
      "continuous",
      "cooldown",
    ]);
    expect(estimateRunSeconds(segs)).toBe(55 * 60);
  });

  it("keeps a legacy cardio prescription as the main block", () => {
    const segs = runningSegmentsFor({
      ...base,
      cardioFormat: "intervals",
      intervals: [{ reps: 6, work: { distanceM: 800, targetPace: "3:50/km" } }],
    });
    expect(segs).toHaveLength(1);
    expect(segs[0].kind === "endurance" && segs[0].steps[0].reps).toBe(6);
  });

  it("estimates distance rows at their pace, and gives up without one", () => {
    const rep = newRunBlock("intervals"); // 5 × 1000 m, rec 90"
    expect(estimateRunSeconds([rep])).toBeNull();
    rep.steps[0].work.targetPace = "4:00/km";
    expect(estimateRunSeconds([rep])).toBe(5 * (240 + 90));
  });

  it("is saved with its blocks and a legacy copy, and converts for Garmin", () => {
    const segs = [newRunBlock("warmup"), newRunBlock("intervals"), newRunBlock("cooldown")];
    const saved = serializeSessionForWrite({ ...base, sport: "running", segments: segs });
    expect(saved.type).toBe("cardio");
    expect(saved.sport).toBe("running");
    expect(normalizeSession(saved)).toEqual(segs);
    expect(saved.intervals).toHaveLength(3);
    expect(saved.cardioFormat).toBe("intervals");

    const r = sessionToGarminWorkout(saved); // no program sport, no paces: sport is enough
    expect(r.ok).toBe(true);
  });
});
