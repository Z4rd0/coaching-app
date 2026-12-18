import type { WorkoutLog } from "@/types";
import { ACTIVITY_SPORT_LABELS } from "@/lib/activity-sport";
import { workoutSummary } from "@/lib/garmin-workout";

/** The name a log is listed under: the planned title, else what the session
 *  asked for, else the name the watch gave the activity. */
export function logTitle(log: Pick<WorkoutLog, "plannedSession" | "source" | "activitySport">): string {
  return (
    log.plannedSession?.title?.trim() ||
    (log.plannedSession && workoutSummary(log.plannedSession)) ||
    log.source?.activityName?.trim() ||
    (log.activitySport && ACTIVITY_SPORT_LABELS[log.activitySport]) ||
    "Sessione libera"
  );
}
