/**
 * The sport of an activity received from a device, and how its numbers read:
 * runners think in min/km, cyclists in km/h, swimmers in time per 100 m.
 * Pure and client-safe.
 */
import type { ActivitySport, CardioLog, Lap, Session } from "@/types";

export const ACTIVITY_SPORT_LABELS: Record<ActivitySport, string> = {
  running: "Corsa",
  cycling: "Bici",
  swimming: "Nuoto",
  hiking: "Escursionismo",
  rowing: "Canottaggio",
  gym_cardio: "Cardio in palestra",
};

/**
 * Garmin activity types we import (Activity API, Appendix A). Left out on
 * purpose: strength and other lifting work (the athlete logs the loads by
 * hand, so importing would double it), walks, multisport containers and
 * transitions. Motor-assisted rides are in: heart rate and time still count.
 */
const GARMIN_TYPES: Record<ActivitySport, string[]> = {
  running: [
    "RUNNING", "INDOOR_RUNNING", "OBSTACLE_RUN", "STREET_RUNNING", "TRACK_RUNNING",
    "TRAIL_RUNNING", "TREADMILL_RUNNING", "ULTRA_RUN", "VIRTUAL_RUN",
  ],
  cycling: [
    "CYCLING", "BMX", "CYCLOCROSS", "DOWNHILL_BIKING", "E_BIKE_FITNESS", "E_BIKE_MOUNTAIN", "ENDURO_MTB", "E_ENDURO_MTB",
    "GRAVEL_CYCLING", "INDOOR_CYCLING", "MOUNTAIN_BIKING", "RECUMBENT_CYCLING", "ROAD_BIKING",
    "TRACK_CYCLING", "VIRTUAL_RIDE",
  ],
  swimming: ["SWIMMING", "LAP_SWIMMING", "OPEN_WATER_SWIMMING"],
  hiking: ["HIKING"],
  rowing: ["ROWING", "ROWING_V2", "INDOOR_ROWING"],
  gym_cardio: ["ELLIPTICAL", "INDOOR_CARDIO", "STAIR_CLIMBING"],
};

const SPORT_BY_TYPE = new Map(
  (Object.entries(GARMIN_TYPES) as [ActivitySport, string[]][]).flatMap(([sport, types]) =>
    types.map((t) => [t, sport] as const)
  )
);

export const sportOfGarminType = (type: string): ActivitySport | undefined => SPORT_BY_TYPE.get(type.toUpperCase());

/** Sport named in a title or in the program's free-text sport. */
const HINTS: [ActivitySport, RegExp][] = [
  ["cycling", /\b(bici|bicicletta|ciclismo|cyclette|spinning|rulli|mtb|bike|cycling|ride)\b/i],
  ["swimming", /\b(nuoto|nuotata|vasche|piscina|swim|swimming)\b/i],
  ["rowing", /\b(canottaggio|vogatore|remoergometro|rowing|rower)\b/i],
  ["hiking", /\b(escursione|escursionismo|trekking|hiking)\b/i],
  ["gym_cardio", /\b(ellittica|stepper|stairmaster|elliptical)\b/i],
  ["running", /\b(corsa|running|run|ripetute|fartlek|jogging)\b/i],
];

/** Undefined when no sport is named, or more than one ("bici + corsa"). */
export function sportHint(text: string | undefined): ActivitySport | undefined {
  if (!text) return undefined;
  const found = HINTS.filter(([, re]) => re.test(text));
  return found.length === 1 ? found[0][0] : undefined;
}

/**
 * Can an activity of `sport` fulfil this endurance session? A run takes any
 * session that doesn't name another sport (plain "cardio" has always been
 * running here); the others need the session or its program to name them, or a
 * commute by bike would tick off the day's run.
 */
export function sessionFitsSport(
  session: Pick<Session, "sport" | "title">,
  programSport: string | undefined,
  sport: ActivitySport
): boolean {
  const declared = session.sport ?? sportHint(session.title) ?? sportHint(programSport);
  return sport === "running" ? declared === undefined || declared === "running" : declared === sport;
}

const clock = (sec: number) => {
  const t = Math.round(sec);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

export const speedKmh = (ms: number) => Math.round(ms * 36) / 10;
export const pacePer100m = (ms: number) => clock(100 / ms);

const kmh = (v: number) => `${v.toFixed(1).replace(".", ",")} km/h`;

/** Average speed of the whole activity, in the sport's own unit. */
export function cardioSpeed(c: CardioLog): { label: string; value: string } | null {
  if (c.avgPaceMinPerKm) return { label: "Passo medio", value: `${c.avgPaceMinPerKm} /km` };
  if (c.avgSpeedKmh) return { label: "Velocità media", value: kmh(c.avgSpeedKmh) };
  if (c.avgPacePer100m) return { label: "Passo medio", value: `${c.avgPacePer100m} /100 m` };
  return null;
}

/** A lap's speed in the sport's unit; null when it has none. */
export function lapSpeed(lap: Lap, sport: ActivitySport | undefined): string | null {
  if (!sport || sport === "running" || sport === "hiking") {
    return lap.avgPaceMinPerKm ? `${lap.avgPaceMinPerKm}/km` : null;
  }
  if (lap.distanceM < 10 || lap.elapsedSec <= 0) return null;
  const ms = lap.distanceM / lap.elapsedSec;
  if (sport === "cycling") return kmh(speedKmh(ms));
  if (sport === "swimming") return `${pacePer100m(ms)}/100 m`;
  return null;
}

export const cadenceUnit = (sport: ActivitySport | undefined): string =>
  sport === "cycling" ? "rpm" : sport === "swimming" ? "bracciate/min" : "passi/min";
