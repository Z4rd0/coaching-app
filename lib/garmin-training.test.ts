import { describe, it, expect, vi, afterEach } from "vitest";
import {
  GarminApiError,
  createGarminSchedule,
  createGarminWorkout,
  deleteGarminWorkout,
  errorKindForStatus,
  garminErrorMessage,
  readId,
  updateGarminWorkout,
} from "@/lib/garmin-training";
import type { GarminWorkout } from "@/lib/garmin-workout";

const workout = { workoutName: "x", sport: "RUNNING" } as unknown as GarminWorkout;

function mockFetch(status: number, body = "", headers: Record<string, string> = {}) {
  const fn = vi.fn(async () => new Response(body || null, { status, headers }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("errors", () => {
  it("maps statuses to kinds", () => {
    expect(errorKindForStatus(401)).toBe("unauthorized");
    expect(errorKindForStatus(412)).toBe("permission");
    expect(errorKindForStatus(429)).toBe("rate_limit");
    expect(errorKindForStatus(500)).toBe("server");
  });

  it("gives actionable messages", () => {
    expect(garminErrorMessage(new GarminApiError("permission", 412))).toMatch(/revocato/);
    expect(garminErrorMessage(new GarminApiError("unauthorized", 401))).toMatch(/ricollegare/);
    expect(garminErrorMessage(new GarminApiError("rate_limit", 429, "", 300))).toMatch(/tra 5 min/);
    expect(garminErrorMessage(new GarminApiError("rate_limit", 429))).toMatch(/qualche minuto/);
  });

  it("throws a typed error with Retry-After on 429", async () => {
    mockFetch(429, "slow down", { "retry-after": "120" });
    const err = await createGarminWorkout("t", workout).catch((e) => e);
    expect(err).toBeInstanceOf(GarminApiError);
    expect(err).toMatchObject({ kind: "rate_limit", status: 429, retryAfterSec: 120 });
  });
});

describe("readId", () => {
  it("accepts objects, numbers and numeric strings", () => {
    expect(readId({ workoutId: 7 }, "workoutId")).toBe(7);
    expect(readId(8, "scheduleId")).toBe(8);
    expect(readId("9", "scheduleId")).toBe(9);
    expect(readId({}, "workoutId")).toBeNull();
    expect(readId("", "workoutId")).toBeNull();
  });
});

describe("calls", () => {
  it("creates a workout with bearer auth and JSON body", async () => {
    const f = mockFetch(200, JSON.stringify({ workoutId: 11, ownerId: 22 }));
    await expect(createGarminWorkout("tok", workout)).resolves.toEqual({ workoutId: 11, ownerId: 22 });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://apis.garmin.com/workoutportal/workout/v2");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(JSON.parse(init.body as string)).toEqual(workout);
  });

  it("updates with the id in path and body", async () => {
    const f = mockFetch(204);
    await updateGarminWorkout("tok", 11, { ...workout, ownerId: 22 });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://apis.garmin.com/training-api/workout/v2/11");
    expect(JSON.parse(init.body as string)).toMatchObject({ workoutId: 11, ownerId: 22 });
  });

  it("schedules a workout on a date and reads a bare id back", async () => {
    const f = mockFetch(200, "33");
    await expect(createGarminSchedule("tok", 11, "2027-01-05")).resolves.toBe(33);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://apis.garmin.com/training-api/schedule/");
    expect(JSON.parse(init.body as string)).toEqual({ workoutId: 11, date: "2027-01-05" });
  });

  it("treats delete of a missing workout as done, but not other errors", async () => {
    mockFetch(404);
    await expect(deleteGarminWorkout("tok", 11)).resolves.toBeUndefined();
    mockFetch(412);
    await expect(deleteGarminWorkout("tok", 11)).rejects.toMatchObject({ kind: "permission" });
  });
});
