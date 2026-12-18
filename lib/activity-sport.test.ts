import { describe, expect, it } from "vitest";
import { cardioSpeed, lapSpeed, sessionFitsSport, sportHint, sportOfGarminType } from "@/lib/activity-sport";

describe("activity sport", () => {
  it("maps Garmin types, leaving out strength, walks and containers", () => {
    expect(sportOfGarminType("TRAIL_RUNNING")).toBe("running");
    expect(sportOfGarminType("virtual_ride")).toBe("cycling");
    expect(sportOfGarminType("LAP_SWIMMING")).toBe("swimming");
    expect(sportOfGarminType("ELLIPTICAL")).toBe("gym_cardio");
    for (const t of ["STRENGTH_TRAINING", "WALKING", "MULTI_SPORT", "BIKE_TO_RUN_TRANSITION"]) {
      expect(sportOfGarminType(t)).toBeUndefined();
    }
  });

  it("reads the sport only when one is named", () => {
    expect(sportHint("Bici 60' Z2")).toBe("cycling");
    expect(sportHint("Nuoto tecnica")).toBe("swimming");
    expect(sportHint("Bici + corsa")).toBeUndefined();
    expect(sportHint("Cardio Z2")).toBeUndefined();
  });

  it("a ride doesn't tick off a run, nor the other way round", () => {
    const plain = { title: "Cardio Z2" };
    expect(sessionFitsSport(plain, undefined, "running")).toBe(true);
    expect(sessionFitsSport(plain, undefined, "cycling")).toBe(false);
    expect(sessionFitsSport(plain, "ciclismo", "cycling")).toBe(true);
    expect(sessionFitsSport({ title: "Bici 60'" }, "Corsa", "cycling")).toBe(true);
    expect(sessionFitsSport({ title: "Bici 60'" }, "Corsa", "running")).toBe(false);
    expect(sessionFitsSport({ title: "Bici", sport: "running" }, undefined, "cycling")).toBe(false);
  });

  it("shows speed in each sport's unit", () => {
    const lap = { index: 1, distanceM: 1000, elapsedSec: 120 };
    expect(lapSpeed(lap, "cycling")).toBe("30,0 km/h");
    expect(lapSpeed({ ...lap, distanceM: 100 }, "swimming")).toBe("2:00/100 m");
    expect(lapSpeed({ ...lap, avgPaceMinPerKm: "5:00" }, undefined)).toBe("5:00/km");
    expect(lapSpeed(lap, "gym_cardio")).toBeNull();
    expect(cardioSpeed({ avgSpeedKmh: 28.4 })).toEqual({ label: "Velocità media", value: "28,4 km/h" });
    expect(cardioSpeed({})).toBeNull();
  });
});
