import { beforeEach, describe, expect, it, vi } from "vitest";
import { serializeSessionForWrite } from "./segments";
import type { Session } from "@/types";

// Minimal Firestore: path → data, merge writes, transactions without conflicts.
let docs: Record<string, Record<string, unknown>> = {};
const ref = (path: string) => ({
  path,
  get: async () => ({ exists: path in docs, data: () => docs[path] }),
  set: async (d: Record<string, unknown>) => void (docs[path] = { ...docs[path], ...d }),
  delete: async () => void delete docs[path],
});
vi.mock("./firebase-admin", () => ({
  getAdminDb: () => ({
    doc: ref,
    runTransaction: async (fn: (tx: unknown) => unknown) =>
      fn({
        get: (r: ReturnType<typeof ref>) => r.get(),
        set: (r: ReturnType<typeof ref>, d: Record<string, unknown>) => r.set(d),
      }),
  }),
}));

const drop = vi.fn(async () => undefined);
vi.mock("./garmin-tokens", () => ({
  GarminNotConnectedError: class extends Error {},
  dropGarminPermission: drop,
  getGarminConnection: async () => ({ refreshExpiresAt: Date.now() + 1e9, permissions: ["WORKOUT_IMPORT"] }),
  withGarminToken: (_uid: string, fn: (t: string) => unknown) => fn("token"),
}));

const create = vi.fn();
vi.mock("./garmin-training", async (orig) => ({
  ...(await orig<typeof import("./garmin-training")>()),
  createGarminWorkout: create,
  createGarminSchedule: async () => 7,
}));

const { pushUpcomingToGarmin } = await import("./garmin-sync");
const { GarminApiError } = await import("./garmin-training");

const run = (id: string, dayOfWeek: number) =>
  serializeSessionForWrite({
    id, dayOfWeek, type: "cardio", title: id, exercises: [], targetRPE: 5, durationMin: 30, notes: "",
    cardioFormat: "continuous", intervals: [{ reps: 1, work: { durationSec: 1800 } }],
  } as Session);

const A = { coachId: "c", athleteId: "a", athleteUid: "u" };

beforeEach(() => {
  drop.mockClear();
  create.mockReset().mockResolvedValue({ workoutId: 1, ownerId: 2 });
  docs = {
    "coaches/c/athletes/a/programs/p": {
      name: "P", sport: "Corsa", isActive: true, status: "active", startDate: "2026-12-21",
      cycles: [{ cycleNumber: 1, weeks: [{ weekNumber: 1, sessions: [run("s1", 0), run("s2", 2), run("s3", 4)] }] }],
    },
  };
});

describe("pushUpcomingToGarmin when Garmin stops half way", () => {
  it("still reports what was sent, and tries nothing more", async () => {
    create.mockResolvedValueOnce({ workoutId: 1, ownerId: 2 }).mockRejectedValue(new GarminApiError("rate_limit", 429));
    const r = await pushUpcomingToGarmin(A, "p", "2026-12-21");
    expect(r.sent.map((s) => s.sessionId)).toEqual(["s1"]);
    expect(r.failed.map((s) => s.sessionId)).toEqual(["s2"]);
    expect(r.error).toBeTruthy();
    expect(create).toHaveBeenCalledTimes(2);
    expect(drop).not.toHaveBeenCalled();
  });

  it("records a permission that Garmin says is gone", async () => {
    create.mockRejectedValue(new GarminApiError("permission", 412));
    expect((await pushUpcomingToGarmin(A, "p", "2026-12-21")).error).toBeTruthy();
    expect(drop).toHaveBeenCalledWith("u", "WORKOUT_IMPORT");
  });

  it("goes on after a problem with one session only", async () => {
    create.mockRejectedValueOnce(new GarminApiError("validation" as never, 400));
    const r = await pushUpcomingToGarmin(A, "p", "2026-12-21");
    expect([r.sent.length, r.failed.length, r.error]).toEqual([2, 1, undefined]);
  });

  it("does not touch a program that is not active", async () => {
    docs["coaches/c/athletes/a/programs/p"].isActive = false;
    expect(await pushUpcomingToGarmin(A, "p", "2026-12-21")).toEqual({ skipped: "inactive", sent: [], failed: [] });
  });
});
