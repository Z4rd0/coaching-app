import { describe, it, expect } from "vitest";
import type { Cycle, EnduranceSegment, Segment, Session } from "@/types";
import {
  GARMIN_MAX_STEPS,
  parseHeartRate,
  parsePace,
  paceToSpeed,
  sessionDateISO,
  sessionToGarminWorkout,
  workoutSummary,
  garminWorkoutName,
  sportLooksLikeRunning,
  workoutFingerprint,
  garminSyncState,
  upcomingSessions,
  autoSendFromDate,
  type GarminRepeatStep,
  type GarminWorkoutStep,
} from "@/lib/garmin-workout";

function session(segments: Segment[], extra: Partial<Session> = {}): Session {
  return {
    id: "s1",
    dayOfWeek: 1,
    type: "hybrid",
    title: "Ripetute 1000",
    exercises: [],
    targetRPE: 7,
    durationMin: 60,
    notes: "",
    segments,
    ...extra,
  };
}

function endurance(partial: Partial<EnduranceSegment>): EnduranceSegment {
  return { id: "e", kind: "endurance", format: "intervals", steps: [], ...partial };
}

const RUN = { programSport: "Corsa" };

function convert(s: Session, opts = RUN) {
  const r = sessionToGarminWorkout(s, opts);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r;
}

describe("parsePace", () => {
  it("reads a single pace as a ±5 s/km band", () => {
    expect(parsePace("4:00/km")).toEqual({ slowSec: 245, fastSec: 235 });
    expect(parsePace("4:00 min/km")).toEqual({ slowSec: 245, fastSec: 235 });
    expect(parsePace("4'00\"")).toEqual({ slowSec: 245, fastSec: 235 });
  });

  it("reads a range in either order", () => {
    expect(parsePace("4:00-4:10/km")).toEqual({ slowSec: 250, fastSec: 240 });
    expect(parsePace("4:10 – 4:00")).toEqual({ slowSec: 250, fastSec: 240 });
  });

  it("rejects other units and garbage", () => {
    expect(parsePace("1:45/100m")).toBeNull();
    expect(parsePace("7:00/mi")).toBeNull();
    expect(parsePace("ritmo maratona")).toBeNull();
    expect(parsePace("4:75/km")).toBeNull();
  });

  it("converts to m/s", () => {
    expect(paceToSpeed(240)).toBeCloseTo(4.1667, 4);
  });
});

describe("ways people write targets", () => {
  it.each([
    ["5'30\"/km - 5'40\"/km", 340, 330],
    ["5:30/5:40 al km", 340, 330],
    ["5,30 a 5,40", 340, 330],
    ["circa 5:30 min/km", 335, 325],
    ["5'/km", 305, 295],
  ])("pace %s", (raw, slowSec, fastSec) => expect(parsePace(raw)).toEqual({ slowSec, fastSec }));

  it.each([
    ["≤155", { low: 60, high: 155 }],
    ["<145 bpm", { low: 60, high: 145 }],
    ["max 155", { low: 60, high: 155 }],
    ["fino a 155", { low: 60, high: 155 }],
    ["≥ 150", { low: 150, high: 220 }],
    ["FC 125-132 bpm", { low: 125, high: 132 }],
    ["150/160", { low: 150, high: 160 }],
    ["Z2 (135-147 bpm)", { low: 135, high: 147 }],
    ["Z2 (facile)", { zone: 2 }],
  ])("heart rate %s", (raw, want) => expect(parseHeartRate(raw)).toEqual(want));

  it.each(["Z1-Z2", "75-80%", "150-160-170", "≤15", ""])("doesn't guess heart rate %s", (raw) =>
    expect(parseHeartRate(raw)).toBeNull());
  it.each(["≤5:30/km", "5:30/mi", "5:30-5:40-5:50", ""])("doesn't guess pace %s", (raw) =>
    expect(parsePace(raw)).toBeNull());
});

describe("parseHeartRate", () => {
  it("reads zones, ranges and single values", () => {
    expect(parseHeartRate("Z4")).toEqual({ zone: 4 });
    expect(parseHeartRate("zona 2")).toEqual({ zone: 2 });
    expect(parseHeartRate("170-165")).toEqual({ low: 165, high: 170 });
    expect(parseHeartRate("150 bpm")).toEqual({ low: 147, high: 153 });
  });

  it("rejects the rest", () => {
    expect(parseHeartRate("Z6")).toBeNull();
    expect(parseHeartRate("soglia")).toBeNull();
    expect(parseHeartRate("20-30")).toBeNull();
  });
});

describe("sportLooksLikeRunning", () => {
  it("recognises common running labels", () => {
    for (const s of ["Corsa", "running", "Trail running", "Maratona"]) {
      expect(sportLooksLikeRunning(s)).toBe(true);
    }
    for (const s of ["Ciclismo", "Nuoto", "Generico", "CrossFit", undefined]) {
      expect(sportLooksLikeRunning(s)).toBe(false);
    }
  });
});

describe("sessionToGarminWorkout", () => {
  it("maps warmup, repeats with recovery and cooldown", () => {
    const r = convert(
      session([
        endurance({
          id: "w",
          purpose: "warmup",
          steps: [{ reps: 1, work: { durationSec: 900, targetHR: "Z2" } }],
        }),
        endurance({
          id: "m",
          title: "Serie",
          steps: [
            {
              reps: 5,
              work: { distanceM: 1000, targetPace: "4:00/km" },
              recovery: { durationSec: 120, kind: "jog" },
            },
          ],
        }),
        endurance({
          id: "c",
          purpose: "cooldown",
          steps: [{ reps: 1, work: { distanceM: 2000 } }],
        }),
      ])
    );
    const steps = r.workout.segments[0].steps;
    expect(r.workout.sport).toBe("RUNNING");
    expect(r.workout.segments[0].sport).toBe("RUNNING");
    // The name is the work; the title moves to the description.
    expect(r.workout.workoutName).toBe("5x1000m @4:00 rec 2'");
    expect(r.workout.description).toMatch(/^Ripetute 1000/);
    expect(r.workout.workoutProvider).toBe("Coaching App");
    expect(steps).toHaveLength(3);

    const warm = steps[0] as GarminWorkoutStep;
    expect(warm).toMatchObject({
      type: "WorkoutStep",
      stepOrder: 1,
      intensity: "WARMUP",
      durationType: "TIME",
      durationValue: 900,
      targetType: "HEART_RATE",
      targetValue: 2,
    });

    const rep = steps[1] as GarminRepeatStep;
    expect(rep).toMatchObject({
      type: "WorkoutRepeatStep",
      stepOrder: 2,
      repeatType: "REPEAT_UNTIL_STEPS_CMPLT",
      repeatValue: 5,
    });
    expect(rep.steps[0]).toMatchObject({
      stepOrder: 3,
      intensity: "INTERVAL",
      durationType: "DISTANCE",
      durationValue: 1000,
      durationValueType: "METER",
      targetType: "PACE",
      targetValueLow: 4.082, // 4:05/km — the slower end
      targetValueHigh: 4.255, // 3:55/km
      description: "Serie",
    });
    expect(rep.steps[1]).toMatchObject({
      stepOrder: 4,
      intensity: "RECOVERY",
      durationType: "TIME",
      durationValue: 120,
      targetType: "OPEN",
      description: "Corsa lenta",
    });

    expect(steps[2]).toMatchObject({ stepOrder: 5, intensity: "COOLDOWN", durationValue: 2000 });
    expect(r.stepCount).toBe(5);
  });

  it("keeps a single rep flat, with recovery after it", () => {
    const r = convert(
      session([
        endurance({
          steps: [
            {
              reps: 1,
              work: { durationSec: 1200, targetPace: "4:30-4:40/km" },
              recovery: { durationSec: 60, kind: "stand" },
            },
          ],
        }),
      ])
    );
    const steps = r.workout.segments[0].steps as GarminWorkoutStep[];
    expect(steps.map((s) => s.type)).toEqual(["WorkoutStep", "WorkoutStep"]);
    expect(steps[0].intensity).toBe("ACTIVE");
    expect(steps[1].intensity).toBe("REST");
  });

  it("uses OPEN when neither distance nor time is set, and notes the time when both are", () => {
    const r = convert(
      session([
        endurance({
          steps: [
            { reps: 1, work: {} },
            { reps: 1, work: { distanceM: 400, durationSec: 90 } },
          ],
        }),
      ])
    );
    const [open, both] = r.workout.segments[0].steps as GarminWorkoutStep[];
    expect(open).toMatchObject({ durationType: "OPEN", durationValue: null });
    expect(both).toMatchObject({ durationType: "DISTANCE", durationValue: 400 });
    expect(both.description).toContain("circa 1'30\"");
  });

  it("keeps pace as target and moves HR to the description when both are set", () => {
    const r = convert(
      session([endurance({ steps: [{ reps: 1, work: { durationSec: 600, targetPace: "5:00", targetHR: "Z3" } }] })])
    );
    const s = r.workout.segments[0].steps[0] as GarminWorkoutStep;
    expect(s.targetType).toBe("PACE");
    expect(s.description).toBe("FC Z3");
  });

  it("maps HR bpm ranges", () => {
    const r = convert(
      session([endurance({ steps: [{ reps: 1, work: { durationSec: 600, targetHR: "150-160" } }] })])
    );
    expect(r.workout.segments[0].steps[0]).toMatchObject({
      targetType: "HEART_RATE",
      targetValue: null,
      targetValueLow: 150,
      targetValueHigh: 160,
    });
  });

  it("turns rest segments into REST steps and note segments into the description", () => {
    const r = convert(
      session(
        [
          { id: "n", kind: "note", notes: "Terreno pianeggiante" },
          endurance({ steps: [{ reps: 1, work: { distanceM: 3000 } }] }),
          { id: "r", kind: "rest", durationSec: 180 },
          endurance({ id: "e2", steps: [{ reps: 1, work: { distanceM: 3000 } }] }),
        ],
        { notes: "Gara simulata" }
      )
    );
    expect(r.workout.description).toBe("Ripetute 1000 — Gara simulata — Terreno pianeggiante");
    expect(r.workout.segments[0].steps[1]).toMatchObject({
      intensity: "REST",
      durationType: "TIME",
      durationValue: 180,
    });
  });

  it("converts a legacy cardio session through normalizeSession", () => {
    const r = convert({
      ...session([]),
      segments: undefined,
      type: "cardio",
      notes: "Recuperi attivi",
      cardioFormat: "intervals",
      intervals: [{ reps: 6, work: { distanceM: 400, targetPace: "3:40/km" }, recovery: { durationSec: 90 } }],
    });
    const rep = r.workout.segments[0].steps[0] as GarminRepeatStep;
    expect(rep.repeatValue).toBe(6);
    // Session title/notes go on the workout, not repeated on the first step.
    expect(rep.steps[0].description).toBeNull();
    expect(r.workout.description).toBe("Ripetute 1000 — Recuperi attivi");
  });

  it("turns a stepless continuous run into one timed step", () => {
    const r = convert({
      ...session([]),
      segments: undefined,
      type: "cardio",
      cardioFormat: "continuous",
      durationMin: 45,
    });
    expect(r.workout.segments[0].steps).toEqual([
      expect.objectContaining({ durationType: "TIME", durationValue: 2700, intensity: "ACTIVE" }),
    ]);
  });

  it("accepts a session without running sport when it has paces in min/km", () => {
    const s = session([endurance({ steps: [{ reps: 1, work: { distanceM: 1000, targetPace: "4:00/km" } }] })]);
    expect(sessionToGarminWorkout(s, { programSport: "Generico" }).ok).toBe(true);
  });

  describe("wording Garmin has no field for", () => {
    const one = (work: Record<string, unknown>) => {
      const r = convert(session([endurance({ steps: [{ reps: 1, work }] })]));
      return { step: r.workout.segments[0].steps[0], warnings: r.warnings };
    };

    it("sends a limit such as ≤155 as a range, with no warning", () => {
      const { step, warnings } = one({ distanceM: 18000, targetHR: "≤155" });
      expect(step).toMatchObject({ targetType: "HEART_RATE", targetValueLow: 60, targetValueHigh: 155 });
      expect(warnings).toEqual([]);
    });

    it("sends what it can't read as text, never as a guessed target", () => {
      for (const work of [{ targetHR: "Z1-Z2" }, { targetPace: "veloce" }, { targetPace: "1:45/100m" }, { targetPace: "sotto 5:00" }]) {
        const { step, warnings } = one({ distanceM: 1000, ...work });
        expect(step).toMatchObject({ targetType: "OPEN", durationType: "DISTANCE" });
        expect((step as { description: string }).description).toContain(Object.values(work)[0]);
        expect(warnings).toHaveLength(1);
      }
    });

    it("keeps the readable target when only the other one isn't", () => {
      const { step } = one({ distanceM: 1000, targetPace: "facile", targetHR: "Z2" });
      expect(step).toMatchObject({ targetType: "HEART_RATE", targetValue: 2, description: expect.stringContaining("Passo facile") });
    });

    it("sends a run described only in words, ended by the lap button", () => {
      const r = convert({ ...session([]), segments: undefined, type: "cardio", title: "Easy Run", notes: "40' Z2 + 4x15'' strides", durationMin: undefined as never });
      expect(r.workout.segments[0].steps).toEqual([
        expect.objectContaining({ durationType: "OPEN", targetType: "OPEN", description: "Easy Run — 40' Z2 + 4x15'' strides" }),
      ]);
      expect(r.warnings[0]).toMatch(/tasto Lap/);
    });
  });

  describe("errors", () => {
    function errors(s: Session, opts = RUN) {
      const r = sessionToGarminWorkout(s, opts);
      expect(r.ok).toBe(false);
      return r.ok ? [] : r.errors;
    }

    it("refuses strength and conditioning segments, listing every problem", () => {
      const errs = errors(
        session([
          { id: "s", kind: "strength", groups: [] },
          endurance({ steps: [{ reps: 1, work: { targetPace: "veloce" } }] }),
          { id: "c", kind: "conditioning", structure: "amrap", movements: [] },
        ])
      );
      expect(errs).toHaveLength(2);
      expect(errs[0]).toMatch(/forza/);
      expect(errs[1]).toMatch(/circuito/);
    });

    it("refuses sessions that aren't running", () => {
      expect(
        errors(session([endurance({ steps: [{ reps: 1, work: { durationSec: 600 } }] })]), {
          programSport: "Ciclismo",
        })[0]
      ).toMatch(/Non risulta una seduta di corsa/);
    });

    it("refuses empty sessions and blocks that say nothing", () => {
      expect(errors(session([{ id: "n", kind: "note", notes: "x" }]))[0]).toMatch(/non contiene/);
      expect(
        errors(
          session([
            endurance({ id: "a" }),
            endurance({ id: "b", steps: [{ reps: 1, work: { distanceM: 1000 } }] }),
          ])
        )[0]
      ).toMatch(/blocco è vuoto/);
    });

    it("refuses invalid reps", () => {
      expect(errors(session([endurance({ steps: [{ reps: 0, work: { distanceM: 400 } }] })]))[0]).toMatch(
        /ripetute non valido/
      );
    });

    it("enforces the 100-step limit", () => {
      const tooMany = Array.from({ length: GARMIN_MAX_STEPS + 1 }, () => ({
        reps: 1,
        work: { distanceM: 100 },
      }));
      expect(errors(session([endurance({ steps: tooMany })]))[0]).toMatch(/Troppi step.*101/);

      const exactly = tooMany.slice(0, GARMIN_MAX_STEPS);
      expect(sessionToGarminWorkout(session([endurance({ steps: exactly })]), RUN).ok).toBe(true);
    });
  });
});

describe("sessionDateISO", () => {
  const s = (id: string, dayOfWeek: number, scheduledDate?: string): Session => ({
    ...session([]),
    id,
    dayOfWeek,
    ...(scheduledDate ? { scheduledDate } : {}),
  });
  const cycles: Cycle[] = [
    { cycleNumber: 1, weeks: [{ weekNumber: 1, sessions: [s("a", 0)] }, { weekNumber: 2, sessions: [s("b", 2)] }] },
    { cycleNumber: 2, weeks: [{ weekNumber: 1, sessions: [s("c", 6), s("d", 3, "2027-03-01")] }] },
  ];

  it("places sessions from startDate across cycles, with scheduledDate winning", () => {
    const program = { startDate: "2026-12-14", cycles };
    expect(sessionDateISO(program, "a")).toBe("2026-12-14");
    expect(sessionDateISO(program, "b")).toBe("2026-12-23");
    expect(sessionDateISO(program, "c")).toBe("2027-01-03");
    expect(sessionDateISO(program, "d")).toBe("2027-03-01");
  });

  it("returns null when it can't place the session", () => {
    expect(sessionDateISO({ cycles }, "a")).toBeNull();
    expect(sessionDateISO({ cycles }, "d")).toBe("2027-03-01");
    expect(sessionDateISO({ startDate: "2026-12-14", cycles }, "zzz")).toBeNull();
  });
});

describe("workoutFingerprint", () => {
  it("changes with the payload or the date, not with ownerId", () => {
    const w = convert(session([endurance({ steps: [{ reps: 1, work: { distanceM: 1000 } }] })])).workout;
    const f = workoutFingerprint(w, "2027-01-01");
    expect(workoutFingerprint({ ...w, ownerId: 42 }, "2027-01-01")).toBe(f);
    expect(workoutFingerprint(w, "2027-01-02")).not.toBe(f);
    expect(workoutFingerprint({ ...w, workoutName: "x" }, "2027-01-01")).not.toBe(f);
  });
});

describe("garminSyncState", () => {
  const cur = { payloadFingerprint: "abc", date: "2027-01-05" };
  it("tells not sent, incomplete, synced and outdated apart", () => {
    expect(garminSyncState(null, cur)).toBe("not_sent");
    expect(garminSyncState({ programId: "p", lockedAt: 1 }, cur)).toBe("not_sent");
    expect(garminSyncState({ programId: "p", workoutId: 1 }, cur)).toBe("incomplete");
    const rec = { programId: "p", workoutId: 1, scheduleId: 2, payloadFingerprint: "abc", date: "2027-01-05" };
    expect(garminSyncState(rec, cur)).toBe("synced");
    expect(garminSyncState(rec, { ...cur, date: "2027-01-06" })).toBe("outdated");
    expect(garminSyncState(rec, { ...cur, payloadFingerprint: "zzz" })).toBe("outdated");
    expect(garminSyncState(rec, null)).toBe("synced");
  });
});

describe("running-only fields", () => {
  it("ends a recovery when heart rate drops below the threshold", () => {
    const r = convert(
      session([
        endurance({
          steps: [
            {
              reps: 4,
              work: { distanceM: 1000, targetPace: "3:50/km" },
              recovery: { untilHrBelow: 130, durationSec: 180, kind: "jog" },
            },
          ],
        }),
      ])
    );
    const rep = r.workout.segments[0].steps[0] as GarminRepeatStep;
    const rec = rep.steps[1];
    expect(rec.durationType).toBe("HR_LESS_THAN");
    expect(rec.durationValue).toBe(130);
    expect(rec.durationValueType).toBeNull();
    expect(rec.description).toContain("max 3'");
  });

  it("rejects an impossible heart-rate threshold", () => {
    const r = sessionToGarminWorkout(
      session([endurance({ steps: [{ reps: 1, work: { durationSec: 600, untilHrBelow: 20 } }] })]),
      RUN
    );
    expect(r.ok).toBe(false);
  });

  it("trusts session.sport = running without program sport or paces", () => {
    const s = session([endurance({ format: "continuous", steps: [{ reps: 1, work: { durationSec: 1800, targetHR: "Z2" } }] })]);
    expect(sessionToGarminWorkout(s, {}).ok).toBe(false);
    expect(sessionToGarminWorkout({ ...s, sport: "running" }, {}).ok).toBe(true);
  });
});

describe("automatic send window", () => {
  const run = (id: string, dayOfWeek: number, extra: Partial<Session> = {}) =>
    session([endurance({ format: "continuous", steps: [{ reps: 1, work: { durationSec: 1800 } }] })], {
      id,
      dayOfWeek,
      ...extra,
    });
  const strength = (id: string, dayOfWeek: number): Session => ({
    ...session([{ id: "x", kind: "strength", exercises: [] } as unknown as Segment], { id, dayOfWeek }),
    type: "strength",
  });
  // Week 1 starts Mon 14 Dec 2026, week 2 Mon 21 Dec.
  const program = {
    startDate: "2026-12-14",
    cycles: [
      {
        cycleNumber: 1,
        weeks: [
          { weekNumber: 1, sessions: [run("mon", 0), run("thu", 3), strength("fri-str", 4), run("sun", 6)] },
          { weekNumber: 2, sessions: [run("w2-tue", 1), run("w2-thu", 3), run("pinned", 0, { scheduledDate: "2026-12-30" })] },
        ],
      },
    ] as Cycle[],
  };

  it("takes endurance sessions from today for 7 days, sorted, past and strength left out", () => {
    expect(upcomingSessions(program, "2026-12-17")).toEqual([
      { sessionId: "thu", date: "2026-12-17" },
      { sessionId: "sun", date: "2026-12-20" },
      { sessionId: "w2-tue", date: "2026-12-22" },
    ]);
  });

  it("honours pinned dates and the window size", () => {
    expect(upcomingSessions(program, "2026-12-24", 7).map((s) => s.sessionId)).toEqual(["w2-thu", "pinned"]);
    expect(upcomingSessions(program, "2026-12-17", 1).map((s) => s.sessionId)).toEqual(["thu"]);
    expect(upcomingSessions(program, "nope")).toEqual([]);
  });

  it("trusts the client's today only within a day of the server's", () => {
    const now = new Date("2026-12-17T23:30:00Z");
    expect(autoSendFromDate("2026-12-18", now)).toBe("2026-12-18");
    expect(autoSendFromDate("2026-12-16", now)).toBe("2026-12-16");
    expect(autoSendFromDate("2026-12-25", now)).toBe("2026-12-17");
    expect(autoSendFromDate(undefined, now)).toBe("2026-12-17");
  });
});

describe("workoutSummary", () => {
  const run = (steps: EnduranceSegment["steps"], p: Partial<EnduranceSegment> = {}): EnduranceSegment => ({
    id: Math.random().toString(36).slice(2),
    kind: "endurance",
    format: "intervals",
    steps,
    ...p,
  });
  const s = (segments: Segment[], extra: Partial<Session> = {}): Session =>
    ({ id: "x", dayOfWeek: 0, type: "cardio", sport: "running", title: "Corsa", exercises: [], targetRPE: 5, durationMin: 45, notes: "", segments, ...extra }) as Session;

  it("names an easy run by time and zone", () => {
    expect(workoutSummary(s([run([{ reps: 1, work: { durationSec: 2700, targetHR: "Z2" } }], { format: "continuous" })]))).toBe("45' Z2");
  });

  it("names a plain continuous run from the session duration", () => {
    expect(workoutSummary(s([run([], { format: "continuous" })], { durationMin: 50 }))).toBe("50'");
  });

  it("names reps and leaves out warm-up and cool-down", () => {
    const sess = s([
      run([{ reps: 1, work: { durationSec: 900, targetHR: "Z1" } }], { purpose: "warmup" }),
      run([{ reps: 3, work: { durationSec: 600, targetHR: "zona 3" }, recovery: { durationSec: 120, kind: "jog" } }]),
      run([{ reps: 1, work: { durationSec: 600 } }], { purpose: "cooldown" }),
    ]);
    expect(workoutSummary(sess)).toBe("3x10' Z3 rec 2'");
  });

  it("joins several main parts and formats distances and paces", () => {
    const sess = s([
      run([
        { reps: 6, work: { distanceM: 1000, targetPace: "4:00/km" }, recovery: { durationSec: 90 } },
        { reps: 1, work: { distanceM: 2500, targetPace: "4:30 min/km" } },
      ]),
    ]);
    expect(workoutSummary(sess)).toBe("6x1000m @4:00 rec 1'30\" + 2,5km @4:30");
  });

  it("falls back to the title, then to Corsa, and caps the length", () => {
    expect(garminWorkoutName(s([], { title: "Lungo collinare", durationMin: 0 }))).toBe("Lungo collinare");
    expect(garminWorkoutName(s([], { title: "", durationMin: 0 }))).toBe("Corsa");
    const long = s([run(Array.from({ length: 12 }, () => ({ reps: 10, work: { distanceM: 400, targetPace: "3:30/km" }, recovery: { durationSec: 60 } })))]);
    expect(garminWorkoutName(long).length).toBeLessThanOrEqual(80);
  });
});
