"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import type { WorkoutLog } from "@/types";

/** Laps not marked as Garmin's only come from the Strava import, whose data
 *  is never shared with AI services. */
const fromStrava = (log: WorkoutLog) => !!log.laps?.length && log.source?.provider !== "garmin" && log.lapsSource !== "garmin";

export const aiBlockedMessage = (log: WorkoutLog) =>
  fromStrava(log)
    ? "Questo allenamento arriva da Strava: i suoi dati non possono essere condivisi con Claude."
    : "Questo allenamento arriva da Garmin e manca il consenso all'uso di questi dati con Claude.";

/** Whether a log may be handed to Claude. False for Garmin logs until the
 *  server confirms the athlete's separate consent. Loaded up front: Safari
 *  only lets the click itself write to the clipboard. */
export function useCanShareWithAi(athleteId: string): (log: WorkoutLog) => boolean {
  const { user } = useAuth();
  const [allowed, setAllowed] = useState(false);

  useEffect(() => {
    if (!user || !athleteId) return;
    let live = true;
    setAllowed(false);
    (async () => {
      const res = await fetch(`/api/garmin/athlete-status?athleteId=${encodeURIComponent(athleteId)}`, {
        headers: { Authorization: `Bearer ${await user.getIdToken()}` },
      });
      const data = res.ok ? await res.json() : null;
      if (live) setAllowed(data?.aiAllowed === true);
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [user, athleteId]);

  return (log) => (log.source?.provider === "garmin" ? allowed : !fromStrava(log));
}
