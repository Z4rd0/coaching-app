/**
 * Client side of the automatic Garmin send: after a program is saved or made
 * active, ask the server to put the next 7 days of endurance sessions on the
 * athlete's (or the coach's own) Garmin calendar.
 *
 * Best effort: never throws. Garmin is an extra, the save already succeeded.
 */
import type { User } from "firebase/auth";
import { todayISO } from "./dates";

export interface AutoSendResult {
  skipped?: "inactive" | "not_connected" | "no_permission";
  sent: { sessionId: string; date: string; status: "created" | "updated" | "unchanged" }[];
  failed: { sessionId: string; date: string; error: string; errors?: string[] }[];
  /** Set when the whole call failed (e.g. Garmin rate limit). */
  error?: string;
}

export async function autoSendToGarmin(
  user: User,
  athleteId: string,
  programId: string
): Promise<AutoSendResult | null> {
  try {
    const res = await fetch("/api/garmin/workout/upcoming", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
      body: JSON.stringify({ athleteId, programId, from: todayISO() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { sent: [], failed: [], error: data.error ?? "Invio automatico a Garmin non riuscito." };
    return data as AutoSendResult;
  } catch (err) {
    console.error("garmin auto-send failed:", err);
    return null;
  }
}

/** What to tell the coach, or null when there is nothing worth saying. */
export function autoSendProblem(r: AutoSendResult | null): string | null {
  if (!r) return null;
  if (r.error) return `Garmin: ${r.error}`;
  if (r.failed.length === 0) return null;
  const lines = r.failed.map((f) => `${f.date}: ${[f.error, ...(f.errors ?? [])].join(" ")}`);
  return `Garmin: ${r.failed.length === 1 ? "una seduta non è stata inviata" : `${r.failed.length} sedute non sono state inviate`}.\n${lines.join("\n")}`;
}
