import { describe, it, expect } from "vitest";
import type { Cycle, EnduranceSegment, Session } from "@/types";
import {
  activityLocalDate,
  activityToCardioLog,
  buildGarminLog,
  decideImport,
  extractPushedActivities,
  garminLogId,
  inboxDocId,
  importableSport,
  lapsFromDetails,
  reduceActivityDetail,
  parseGarminActivity,
  pickSession,
  sessionsOn,
  speedToPaceString,
  titledSession,
  DEFAULT_IMPORT_RPE,
  type CandidateSession,
  type DayLog,
  type GarminActivity,
} from "@/lib/garmin-activity";

// 2026-12-15 07:00 UTC = 08:00 in Rome (offset +3600).
const START = Date.UTC(2026, 11, 15, 7, 0, 0) / 1000;

function activity(extra: Partial<GarminActivity> = {}): GarminActivity {
  return {
    summaryId: "s-1",
    activityType: "RUNNING",
    startTimeInSeconds: START,
    startTimeOffsetInSeconds: 3600,
    durationInSeconds: 45 * 60,
    ...extra,
  };
}

const run: EnduranceSegment = { id: "e", kind: "endurance", format: "continuous", steps: [] };

function session(id: string, extra: Partial<Session> = {}): Session {
  return {
    id,
    dayOfWeek: 1, // Tuesday (0 = Monday)
    type: "cardio",
    sport: "running",
    title: "Corsa facile",
    exercises: [],
    targetRPE: 4,
    durationMin: 45,
    notes: "",
    segments: [run],
    ...extra,
  };
}

/** Program starting Monday 2026-12-14: dayOfWeek 1 of week 1 is 2026-12-15. */
function program(sessions: Session[], id = "p1"): { id: string; startDate: string; cycles: Cycle[] } {
  return {
    id,
    startDate: "2026-12-14",
    cycles: [{ name: "C1", weeks: [{ weekNumber: 1, sessions }] } as unknown as Cycle],
  };
}

const cand = (s: Session, programId = "p1"): CandidateSession => ({ programId, sessionId: s.id!, session: s });
const none = new Set<string>();

describe("extractPushedActivities", () => {
  it("reads both lists and keeps the raw item", () => {
    const body = {
      activities: [{ userId: "u1", summaryId: "a", activityType: "RUNNING" }],
      manuallyUpdatedActivities: [{ userId: "u1", summaryId: 42 }],
    };
    const out = extractPushedActivities(body);
    expect(out.map((o) => [o.kind, o.garminUserId, o.summaryId])).toEqual([
      ["activities", "u1", "a"],
      ["manuallyUpdatedActivities", "u1", "42"],
    ]);
    expect(out[0].raw).toBe(body.activities[0]);
  });

  it("drops items without userId or summaryId, and non-objects", () => {
    expect(
      extractPushedActivities({ activities: [{ summaryId: "a" }, { userId: "u" }, "x", null] })
    ).toEqual([]);
    expect(extractPushedActivities(null)).toEqual([]);
    expect(extractPushedActivities({ deregistrations: [{ userId: "u" }] })).toEqual([]);
  });
});

describe("ids", () => {
  it("keeps kinds apart in the inbox and strips slashes", () => {
    expect(inboxDocId("activities", "1")).not.toBe(inboxDocId("manuallyUpdatedActivities", "1"));
    expect(inboxDocId("activities", "a/b")).toBe("activities:a_b");
    expect(garminLogId({ summaryId: "a/b" })).toBe("garmin_a_b");
    expect(garminLogId({ summaryId: "123-detail", activityId: "123" })).toBe(garminLogId({ summaryId: "123", activityId: "123" }));
    expect(garminLogId({ summaryId: "123-detail" })).toBe("garmin_123");
  });
});

describe("parseGarminActivity", () => {
  it("parses the documented example shape", () => {
    const a = parseGarminActivity({
      userId: "u",
      summaryId: "5001968355",
      activityId: 5001968355,
      activityType: "running",
      activityName: "Morning Run",
      startTimeInSeconds: 1452470400,
      startTimeOffsetInSeconds: -21600,
      durationInSeconds: 2700,
      distanceInMeters: 9000.4,
      averageSpeedInMetersPerSecond: 3.333,
      averageHeartRateInBeatsPerMinute: 150,
      maxHeartRateInBeatsPerMinute: 171.0,
      activeKilocalories: 520,
      deviceName: "Forerunner 965",
    });
    expect(a).toMatchObject({
      summaryId: "5001968355",
      activityId: "5001968355",
      activityType: "RUNNING",
      startTimeOffsetInSeconds: -21600,
      durationInSeconds: 2700,
      deviceName: "Forerunner 965",
    });
    expect(a).not.toHaveProperty("isParent");
  });

  it("needs id, type, start and duration; offset defaults to 0", () => {
    expect(parseGarminActivity({ summaryId: "a", activityType: "RUNNING", startTimeInSeconds: 1 })).toBeNull();
    expect(
      parseGarminActivity({ summaryId: "a", activityType: "RUNNING", startTimeInSeconds: 1, durationInSeconds: 60 })
        ?.startTimeOffsetInSeconds
    ).toBe(0);
  });
});

describe("importableSport", () => {
  it("names the sport, or nothing for what we leave out", () => {
    for (const t of ["RUNNING", "TRAIL_RUNNING", "TREADMILL_RUNNING", "TRACK_RUNNING", "VIRTUAL_RUN"]) {
      expect(importableSport(activity({ activityType: t }))).toBe("running");
    }
    for (const t of ["WALKING", "STRENGTH_TRAINING", "MULTI_SPORT"]) {
      expect(importableSport(activity({ activityType: t }))).toBeUndefined();
    }
  });

  it("skips multisport parents and empty runs", () => {
    expect(importableSport(activity({ isParent: true }))).toBeUndefined();
    expect(importableSport(activity({ durationInSeconds: 0 }))).toBeUndefined();
  });
});

describe("activityLocalDate", () => {
  it("uses the device offset, not UTC", () => {
    // 23:30 UTC on the 14th is 00:30 on the 15th in Rome…
    const lateUtc = Date.UTC(2026, 11, 14, 23, 30) / 1000;
    expect(activityLocalDate({ startTimeInSeconds: lateUtc, startTimeOffsetInSeconds: 3600 })).toBe("2026-12-15");
    // …and still the 14th in New York.
    expect(activityLocalDate({ startTimeInSeconds: lateUtc, startTimeOffsetInSeconds: -5 * 3600 })).toBe(
      "2026-12-14"
    );
  });
});

describe("speedToPaceString", () => {
  it("formats min:ss per km without a :60 carry bug", () => {
    expect(speedToPaceString(1000 / 300)).toBe("5:00");
    expect(speedToPaceString(1000 / 299.6)).toBe("5:00");
    expect(speedToPaceString(1000 / 359.6)).toBe("6:00");
    expect(speedToPaceString(2.888999938964844)).toBe("5:46");
  });

  it("returns nothing for zero, negative or walking-slow speeds", () => {
    expect(speedToPaceString(0)).toBeUndefined();
    expect(speedToPaceString(-1)).toBeUndefined();
    expect(speedToPaceString(0.2)).toBeUndefined();
    expect(speedToPaceString(undefined)).toBeUndefined();
  });
});

describe("activityToCardioLog", () => {
  it("rounds what Garmin measured and omits what it didn't", () => {
    expect(
      activityToCardioLog(
        activity({
          distanceInMeters: 10012.6,
          averageSpeedInMetersPerSecond: 1000 / 270,
          averageHeartRateInBeatsPerMinute: 149.6,
          maxHeartRateInBeatsPerMinute: 171.2,
          activeKilocalories: 612.4,
          averageRunCadenceInStepsPerMinute: 180.875,
          maxRunCadenceInStepsPerMinute: 191,
          totalElevationGainInMeters: 0,
          totalElevationLossInMeters: 92.4,
        })
      )
    ).toEqual({
      distanceMeters: 10013,
      avgPaceMinPerKm: "4:30",
      avgHeartRate: 150,
      maxHeartRate: 171,
      calories: 612,
      durationSec: 2700,
      elevationGainM: 0,
      elevationLossM: 92,
      avgCadence: 181,
      maxCadence: 191,
    });
    expect(activityToCardioLog(activity())).toEqual({ durationSec: 2700 });
  });
});

describe("sessionsOn", () => {
  it("finds endurance sessions on that date, dated by weekday or pinned", () => {
    const tue = session("tue");
    const pinned = session("pinned", { dayOfWeek: 4, scheduledDate: "2026-12-15" });
    const thu = session("thu", { dayOfWeek: 3 });
    const strength = session("gym", { type: "strength", sport: undefined, segments: [] });
    const rest = session("rest", { type: "rest" });
    const noId = session("x", { id: undefined });
    const found = sessionsOn(program([tue, pinned, thu, strength, rest, noId]), "2026-12-15", "running");
    expect(found.map((c) => c.sessionId)).toEqual(["tue", "pinned"]);
    expect(found[0].programId).toBe("p1");
  });

  it("finds nothing without a start date (sessions can't be dated)", () => {
    const p = { ...program([session("tue")]), startDate: undefined };
    expect(sessionsOn(p, "2026-12-15", "running")).toEqual([]);
  });
});

describe("pickSession", () => {
  const easy = cand(session("easy", { title: "Corsa facile", durationMin: 40 }));
  const reps = cand(session("reps", { title: "Ripetute 6x1000", durationMin: 70 }));

  it("takes the only candidate, or none", () => {
    expect(pickSession([easy], activity(), none)).toBe(easy);
    expect(pickSession([], activity(), none)).toBeNull();
  });

  it("prefers the activity name, then what was sent to Garmin, then duration", () => {
    const a = activity({ durationInSeconds: 40 * 60, activityName: "ripetute 6x1000 " });
    expect(pickSession([easy, reps], a, none)).toBe(reps);
    expect(pickSession([easy, reps], activity({ durationInSeconds: 40 * 60 }), new Set(["reps"]))).toBe(reps);
    expect(pickSession([easy, reps], activity({ durationInSeconds: 68 * 60 }), none)).toBe(reps);
    expect(pickSession([easy, reps], activity({ durationInSeconds: 38 * 60 }), none)).toBe(easy);
  });
});

describe("decideImport", () => {
  const s1 = cand(session("s1", { durationMin: 45 }));
  const s2 = cand(session("s2", { durationMin: 30 }));

  it("creates a log linked to the planned session", () => {
    expect(decideImport([s1], [], activity(), none)).toEqual({ action: "create", match: s1 });
  });

  it("creates a free log when nothing is planned", () => {
    expect(decideImport([], [], activity(), none)).toEqual({ action: "create", match: null });
  });

  it("is a duplicate of a Strava/manual log of the same session", () => {
    const logs: DayLog[] = [{ id: "L1", sessionId: "s1", sessionType: "cardio", actualDurationMin: 50 }];
    expect(decideImport([s1], logs, activity(), none)).toEqual({
      action: "duplicate",
      logId: "L1",
      reason: "same_session",
    });
  });

  it("is a duplicate of a free cardio log of similar duration (e.g. imported from Strava)", () => {
    const logs: DayLog[] = [{ id: "L2", sessionType: "cardio", actualDurationMin: 41 }];
    expect(decideImport([s1], logs, activity(), none)).toMatchObject({ action: "duplicate", logId: "L2" });
    expect(decideImport([], logs, activity(), none)).toMatchObject({ action: "duplicate", logId: "L2" });
  });

  it("is not a duplicate of a free log of a different length or kind", () => {
    const logs: DayLog[] = [
      { id: "short", sessionType: "cardio", actualDurationMin: 20 },
      { id: "gym", sessionType: "strength", actualDurationMin: 45 },
    ];
    expect(decideImport([], logs, activity(), none)).toEqual({ action: "create", match: null });
  });

  it("fills the session not logged yet on a double-session day", () => {
    const logs: DayLog[] = [{ id: "g1", sessionId: "s1", provider: "garmin", actualDurationMin: 45 }];
    expect(decideImport([s1, s2], logs, activity({ durationInSeconds: 45 * 60 }), none)).toEqual({
      action: "create",
      match: s2,
    });
  });

  it("a second Garmin run on a session a Garmin run already fulfilled becomes a free log", () => {
    const logs: DayLog[] = [{ id: "g1", sessionId: "s1", provider: "garmin", actualDurationMin: 45 }];
    expect(decideImport([s1], logs, activity(), none)).toEqual({ action: "create", match: null });
  });

  it("never treats a Garmin free log as the same run", () => {
    const logs: DayLog[] = [{ id: "g1", provider: "garmin", sessionType: "cardio", actualDurationMin: 45 }];
    expect(decideImport([], logs, activity(), none)).toEqual({ action: "create", match: null });
  });
});

describe("buildGarminLog", () => {
  const full = activity({
    activityId: "99",
    activityName: "Corsa facile",
    deviceName: "Forerunner 965",
    distanceInMeters: 9000,
    averageSpeedInMetersPerSecond: 1000 / 300,
    averageHeartRateInBeatsPerMinute: 140,
  });

  it("links the planned session and uses its target RPE as a pending placeholder", () => {
    const s = session("s1", { targetRPE: 4, dayOfWeek: 1 });
    const log = buildGarminLog(full, cand(s), "athlete");
    expect(log).toMatchObject({
      programId: "p1",
      sessionRef: { sessionId: "s1", dayOfWeek: 1 },
      plannedSession: s,
      actualDurationMin: 45,
      perceivedRPE: 4,
      rpePending: true,
      mood: 3,
      energyLevel: 3,
      notes: "",
      writtenBy: "athlete",
      sessionType: "cardio",
      cardioLog: { distanceMeters: 9000, avgPaceMinPerKm: "5:00", avgHeartRate: 140 },
      source: {
        provider: "garmin",
        summaryId: "s-1",
        activityId: "99",
        activityName: "Corsa facile",
        deviceName: "Forerunner 965",
      },
    });
  });

  it("free run: no session fields, default RPE, written by the coach for their own training", () => {
    const log = buildGarminLog(activity(), null, "coach");
    expect(log).not.toHaveProperty("programId");
    expect(log).not.toHaveProperty("sessionRef");
    expect(log).not.toHaveProperty("plannedSession");
    expect(log.cardioLog).toEqual({ durationSec: 2700 });
    expect(log.perceivedRPE).toBe(DEFAULT_IMPORT_RPE);
    expect(log.sessionType).toBe("cardio");
    expect(log.writtenBy).toBe("coach");
    expect(log.source).toEqual({ provider: "garmin", summaryId: "s-1" });
  });

  it("falls back to the default RPE when the target is out of range", () => {
    expect(buildGarminLog(activity(), cand(session("s", { targetRPE: 0 })), "athlete").perceivedRPE).toBe(
      DEFAULT_IMPORT_RPE
    );
  });

  it("contains no undefined values (Firestore Admin rejects them)", () => {
    const hasUndefined = (v: unknown): boolean =>
      v === undefined || (!!v && typeof v === "object" && Object.values(v).some(hasUndefined));
    expect(hasUndefined(buildGarminLog(activity(), null, "athlete"))).toBe(false);
    expect(hasUndefined(buildGarminLog(full, cand(session("s1")), "athlete"))).toBe(false);
  });
});

// ─── Laps from Activity Details ───────────────────────────────────────────────

/** Steady 1 s samples: `segments` of [seconds, m/s, bpm]. Timer = clock. */
function samplesFor(t0: number, segments: [number, number, number][]) {
  const out: Record<string, number>[] = [];
  let t = t0;
  let dist = 0;
  for (const [secs, speed, hr] of segments) {
    for (let i = 0; i < secs; i++) {
      out.push({ startTimeInSeconds: t, totalDistanceInMeters: dist, timerDurationInSeconds: t - t0, heartRate: hr, stepsPerMinute: 170 });
      t += 1;
      dist += speed;
    }
  }
  out.push({ startTimeInSeconds: t, totalDistanceInMeters: dist, timerDurationInSeconds: t - t0, heartRate: 0 });
  return out;
}

describe("lapsFromDetails", () => {
  const t0 = 1_700_000_000;
  // 2 × (1000 m at 4:00/km, 150 bpm + 90 s recovery at 2 m/s, 120 bpm)
  const segs: [number, number, number][] = [
    [240, 1000 / 240, 150],
    [90, 2, 120],
    [240, 1000 / 240, 160],
    [90, 2, 125],
  ];
  const samples = samplesFor(t0, segs);
  const lapStarts = [0, 240, 330, 570].map((o) => ({ startTimeInSeconds: t0 + o }));

  it("splits reps and recoveries with distance, time, pace and HR", () => {
    const laps = lapsFromDetails(samples, lapStarts);
    expect(laps).toHaveLength(4);
    expect(laps[0]).toEqual({ index: 1, distanceM: 1000, elapsedSec: 240, startSec: 0, avgPaceMinPerKm: "4:00", avgHR: 150, maxHR: 150, avgCadence: 170 });
    expect(laps[1]).toMatchObject({ index: 2, distanceM: 180, elapsedSec: 90, avgHR: 120 });
    expect(laps[2]).toMatchObject({ distanceM: 1000, elapsedSec: 240, avgPaceMinPerKm: "4:00", avgHR: 160 });
    expect(laps[3]).toMatchObject({ index: 4, elapsedSec: 90, startSec: 570, avgHR: 125 });
  });

  it("uses timer time, so a pause inside a lap doesn't count", () => {
    const paused = samplesFor(t0, [[100, 4, 150]]).map((s) =>
      s.startTimeInSeconds >= t0 + 50 ? { ...s, startTimeInSeconds: s.startTimeInSeconds + 30 } : s
    );
    const laps = lapsFromDetails(paused, [{ startTimeInSeconds: t0 }, { startTimeInSeconds: t0 + 80 }]);
    expect(laps[0].elapsedSec).toBe(50);
    expect(laps[0].distanceM).toBe(200);
  });

  it("returns nothing for one lap, no laps or no samples (manual activities)", () => {
    expect(lapsFromDetails(samples, [{ startTimeInSeconds: t0 }])).toEqual([]);
    expect(lapsFromDetails(samples, undefined)).toEqual([]);
    expect(lapsFromDetails([], lapStarts)).toEqual([]);
  });

  describe("climb and descent", () => {
    // 60 m up over 300 s, 60 m down over 360 s, with ±1 m of sensor noise and a spike.
    const noise = (i: number) => Math.sin(i * 1.7) * 0.6 + Math.cos(i * 0.9) * 0.4 + (i === 100 ? 12 : 0);
    const hill = (i: number) => (i <= 300 ? i / 5 : 60 - (i - 300) / 6);
    const withElev = (f: (i: number) => number) => samples.map((s, i) => ({ ...s, elevationInMeters: 100 + f(i) }));
    const near = (v: number | undefined, want: number) => expect(Math.abs((v ?? NaN) - want)).toBeLessThanOrEqual(3);

    it("splits a hill among the laps it crosses", () => {
      const laps = lapsFromDetails(withElev((i) => hill(i) + noise(i)), lapStarts);
      near(laps[0].elevationGainM, 48);
      expect(laps[0].elevationLossM).toBe(0);
      near(laps[1].elevationGainM, 12); // the top is inside this lap
      near(laps[1].elevationLossM, 5);
      near(laps[2].elevationLossM, 40);
      expect(laps[2].elevationGainM).toBe(0);
      near(laps.reduce((t, l) => t + l.elevationGainM!, 0), 60);
      near(laps.reduce((t, l) => t + l.elevationLossM!, 0), 60);
    });

    it("sees no hills in noise, and says nothing without altitude", () => {
      for (const l of lapsFromDetails(withElev((i) => noise(i)), lapStarts)) {
        expect([l.elevationGainM, l.elevationLossM]).toEqual([0, 0]);
      }
      expect(lapsFromDetails(samples, lapStarts)[0]).not.toHaveProperty("elevationGainM");
    });

    it("keeps short real hills: 3 × 8 m", () => {
      const reps = withElev((i) => (i < 360 ? 4 - 4 * Math.cos((i / 120) * 2 * Math.PI) : 0));
      const laps = lapsFromDetails(reps, lapStarts);
      near(laps.reduce((t, l) => t + l.elevationGainM!, 0), 24);
    });
  });

  it("falls back to clock time when samples have no timer", () => {
    const noTimer = samples.map((s) => {
      const copy = { ...s };
      delete copy.timerDurationInSeconds;
      return copy;
    });
    expect(lapsFromDetails(noTimer, lapStarts)[1]).toMatchObject({ elapsedSec: 90, startSec: 240 });
  });
});

describe("stored laps", () => {
  const parse = (cadences: number[], activityCadence?: number) =>
    parseGarminActivity({
      summaryId: "1",
      activityType: "RUNNING",
      startTimeInSeconds: 1,
      durationInSeconds: 600,
      ...(activityCadence ? { averageRunCadenceInStepsPerMinute: activityCadence } : {}),
      computedLaps: cadences.map((avgCadence, i) => ({ index: i + 1, distanceM: 900, elapsedSec: 300, avgCadence })),
    })!.laps!;

  it("counts both feet when the samples counted one", () => {
    expect(parse([87, 93], 180.9).map((l) => l.avgCadence)).toEqual([174, 186]);
  });
  it("leaves cadence alone when it already agrees, or can't be checked", () => {
    expect(parse([174, 186], 180.9).map((l) => l.avgCadence)).toEqual([174, 186]);
    expect(parse([87, 93]).map((l) => l.avgCadence)).toEqual([87, 93]);
  });
  it("fills the start of laps stored without it", () => {
    expect(parse([87, 93]).map((l) => l.startSec)).toEqual([0, 300]);
  });
});

describe("titledSession", () => {
  it("names an untitled session after its work and keeps a real title", () => {
    const main: EnduranceSegment = {
      ...run,
      format: "intervals",
      steps: [{ reps: 3, work: { durationSec: 600, targetPace: "4:50-5:10/km" }, recovery: { durationSec: 120 } }],
    };
    const untitled = session("x", { title: "", segments: [main] });
    expect(titledSession(untitled).title).toBe("3x10' @4:50-5:10 rec 2'");
    expect(titledSession({ ...untitled, title: "Soglia" }).title).toBe("Soglia");
  });
});

describe("reduceActivityDetail", () => {
  it("keeps the summary and the laps, drops samples and coordinates", () => {
    const t0 = 1_700_000_000;
    const raw = {
      userId: "u",
      summaryId: "123-detail",
      activityId: 123,
      summary: {
        activityType: "RUNNING",
        startTimeInSeconds: t0,
        startTimeOffsetInSeconds: 3600,
        durationInSeconds: 660,
        startingLatitudeInDegree: 45.1,
        startingLongitudeInDegree: 9.2,
      },
      samples: samplesFor(t0, [[330, 3, 140], [330, 3, 150]]),
      laps: [{ startTimeInSeconds: t0 }, { startTimeInSeconds: t0 + 330 }],
    };
    const r = reduceActivityDetail(raw);
    expect(r).not.toHaveProperty("samples");
    expect(r).not.toHaveProperty("startingLatitudeInDegree");
    expect(r.summaryId).toBe("123-detail");
    const a = parseGarminActivity(r)!;
    expect(a.activityId).toBe("123");
    expect(a.laps).toHaveLength(2);
    expect(garminLogId(a)).toBe("garmin_123");
    // …and the pushed item comes out reduced.
    const [pushed] = extractPushedActivities({ activityDetails: [raw] });
    expect(pushed.kind).toBe("activityDetails");
    expect(pushed.raw).not.toHaveProperty("samples");
  });

  it("puts the laps on the log", () => {
    const laps = [
      { index: 1, distanceM: 1000, elapsedSec: 240 },
      { index: 2, distanceM: 200, elapsedSec: 90 },
    ];
    expect(buildGarminLog(activity({ laps }), null, "athlete").laps).toEqual(laps);
    expect(buildGarminLog(activity(), null, "athlete")).not.toHaveProperty("laps");
  });
});

describe("other sports", () => {
  const ride = activity({
    activityType: "ROAD_BIKING",
    distanceInMeters: 25000,
    averageSpeedInMetersPerSecond: 25000 / 2700,
    averageBikeCadenceInRoundsPerMinute: 84.6,
  });

  it("a ride has speed and rpm, no running pace, on the log or its laps", () => {
    const laps = [
      { index: 1, distanceM: 10000, elapsedSec: 1100, avgPaceMinPerKm: "1:50" },
      { index: 2, distanceM: 15000, elapsedSec: 1600, avgPaceMinPerKm: "1:47" },
    ];
    const log = buildGarminLog({ ...ride, laps }, null, "athlete");
    expect(log).toMatchObject({ activitySport: "cycling", sessionType: "cardio" });
    expect(log.cardioLog).toEqual({ distanceMeters: 25000, avgSpeedKmh: 33.3, durationSec: 2700, avgCadence: 85 });
    expect(log.laps!.every((l) => !("avgPaceMinPerKm" in l))).toBe(true);
  });

  it("a swim has a pace per 100 m", () => {
    const swim = activity({ activityType: "LAP_SWIMMING", distanceInMeters: 1500, averageSpeedInMetersPerSecond: 1500 / 2700 });
    expect(activityToCardioLog(swim)).toEqual({ distanceMeters: 1500, avgPacePer100m: "3:00", durationSec: 2700 });
  });

  it("fulfils only sessions of its sport", () => {
    const p = program([session("r"), session("b", { sport: undefined, title: "Bici Z2" })]);
    const ids = (sport: "running" | "cycling" | "swimming") => sessionsOn(p, "2026-12-15", sport).map((c) => c.sessionId);
    expect(ids("running")).toEqual(["r"]);
    expect(ids("cycling")).toEqual(["b"]);
    expect(ids("swimming")).toEqual([]);
  });

  it("isn't mistaken for a hand-typed run of the same length", () => {
    const base = { id: "m", actualDurationMin: 45, sessionType: "cardio" };
    const action = (l: DayLog) => decideImport([], [l], ride, none).action;
    expect(action({ ...base, distanceMeters: 9000 })).toBe("create");
    expect(action({ ...base, title: "Corsa facile" })).toBe("create");
    expect(action({ ...base, distanceMeters: 24000 })).toBe("duplicate");
    expect(action(base)).toBe("duplicate");
  });
});
