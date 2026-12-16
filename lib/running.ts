/**
 * "Corsa" sessions: the small vocabulary the running editor speaks.
 * Pure and client-safe — parsing/formatting of what a coach types, and the
 * blocks a run is made of. Stored as ordinary EnduranceSegments (one block =
 * one segment), so every reader of `segments` keeps working.
 */
import type { CardioIntervalStep, EnduranceSegment, Segment, Session } from "@/types";
import { parseHeartRate, parsePace } from "./garmin-workout";

// ─── Blocks ───────────────────────────────────────────────────────────────────

export type RunBlockKind = "warmup" | "continuous" | "intervals" | "cooldown";

export const RUN_BLOCK_LABELS: Record<RunBlockKind, string> = {
  warmup: "Riscaldamento",
  continuous: "Corsa continua",
  intervals: "Ripetute",
  cooldown: "Defaticamento",
};

let seq = 0;
const blockId = () => `run-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export function newRunBlock(kind: RunBlockKind): EnduranceSegment {
  const base = { id: blockId(), kind: "endurance" as const };
  switch (kind) {
    case "warmup":
      return { ...base, purpose: "warmup", format: "continuous", steps: [{ reps: 1, work: { durationSec: 15 * 60, targetHR: "Z2" } }] };
    case "cooldown":
      return { ...base, purpose: "cooldown", format: "continuous", steps: [{ reps: 1, work: { durationSec: 10 * 60, targetHR: "Z1" } }] };
    case "continuous":
      return { ...base, purpose: "main", format: "continuous", steps: [{ reps: 1, work: { durationSec: 30 * 60 } }] };
    case "intervals":
      return {
        ...base,
        purpose: "main",
        format: "intervals",
        steps: [{ reps: 5, work: { distanceM: 1000 }, recovery: { durationSec: 90, kind: "jog" } }],
      };
  }
}

/** Which editor block a segment is, from its purpose and format. */
export function runBlockKind(seg: EnduranceSegment): RunBlockKind {
  if (seg.purpose === "warmup") return "warmup";
  if (seg.purpose === "cooldown") return "cooldown";
  return seg.format === "continuous" || seg.format === "progression" ? "continuous" : "intervals";
}

/**
 * Segments for a session switched to "Corsa". Keeps running blocks already
 * authored; otherwise turns a legacy cardio prescription into one main block;
 * otherwise starts from warm-up · 30' · cool-down.
 */
export function runningSegmentsFor(s: Session): Segment[] {
  const segs = s.segments ?? [];
  if (segs.length && segs.every((x) => x.kind === "endurance")) return segs;
  if (s.intervals?.length) {
    return [{ id: blockId(), kind: "endurance", purpose: "main", format: s.cardioFormat ?? "intervals", steps: s.intervals }];
  }
  return [newRunBlock("warmup"), newRunBlock("continuous"), newRunBlock("cooldown")];
}

// ─── Distance ─────────────────────────────────────────────────────────────────

/** "400", "400 m", "1,5 km", "10k", "1.2km" → metres. A bare number under 50
 *  is read as km ("10" = 10 km), otherwise as metres ("400" = 400 m). */
export function parseDistance(raw: string): number | null {
  const m = raw.trim().toLowerCase().replace(",", ".").match(/^(\d+(?:\.\d+)?)\s*(km|k|m)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!(n > 0)) return null;
  const unit = m[2] ?? (n < 50 ? "km" : "m");
  return Math.round(unit === "m" ? n : n * 1000);
}

export function formatDistance(m: number): string {
  if (m < 1000) return `${m} m`;
  const km = Math.round(m / 10) / 100; // 2 decimals at most
  return `${String(km).replace(".", ",")} km`;
}

// ─── Time ─────────────────────────────────────────────────────────────────────

/** "30" (minutes), "3:30" (m:ss), "1:05:00" (h:mm:ss), "45s" (seconds) → seconds. */
export function parseClock(raw: string): number | null {
  const t = raw.trim().toLowerCase();
  if (!t) return null;
  let m = t.match(/^(\d+)\s*(?:s|sec|")$/);
  if (m) return Number(m[1]) > 0 ? Number(m[1]) : null;
  m = t.match(/^(\d+(?:[.,]\d+)?)\s*(?:min|m|['’])?$/);
  if (m) {
    const s = Math.round(Number(m[1].replace(",", ".")) * 60);
    return s > 0 ? s : null;
  }
  m = t.match(/^(\d+):([0-5]\d)$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]) || null;
  m = t.match(/^(\d+):([0-5]\d):([0-5]\d)$/);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) || null;
  return null;
}

export function formatClock(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const ss = String(sec % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

// ─── Pace ─────────────────────────────────────────────────────────────────────

/** "4:10" → seconds per km (2:00–15:00/km accepted as a running pace). */
export function parsePaceClock(raw: string): number | null {
  const m = raw.trim().replace(/['’.]/g, ":").replace(/"/g, "").match(/^(\d{1,2}):([0-5]\d)$/);
  if (!m) return null;
  const sec = Number(m[1]) * 60 + Number(m[2]);
  return sec >= 120 && sec <= 900 ? sec : null;
}

const fmtPace = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

/** Two editor fields → the stored targetPace ("4:05-4:15/km", or one pace). */
export function paceTargetFrom(fast: string, slow: string): string | undefined {
  const a = parsePaceClock(fast);
  const b = parsePaceClock(slow);
  if (a == null && b == null) return undefined;
  if (a == null || b == null || a === b) return `${fmtPace((a ?? b)!)}/km`;
  return `${fmtPace(Math.min(a, b))}-${fmtPace(Math.max(a, b))}/km`;
}

/** Stored targetPace → the editor's two fields (fast, slow). A single pace
 *  shows in the first field only (it is sent to Garmin as ±5 s/km). */
export function paceFields(target?: string): { fast: string; slow: string } {
  if (!target?.trim()) return { fast: "", slow: "" };
  const single = target.trim().match(/^(\d{1,2}:[0-5]\d)\s*(?:min\s*)?(?:\/\s*km)?$/i);
  if (single) return { fast: single[1], slow: "" };
  const p = parsePace(target);
  if (!p) return { fast: target, slow: "" };
  return { fast: fmtPace(p.fastSec), slow: fmtPace(p.slowSec) };
}

// ─── Target mode ──────────────────────────────────────────────────────────────

export type TargetMode = "none" | "pace" | "zone" | "bpm";

/** Garmin takes one target per running step: the editor shows one. */
export function targetMode(step: CardioIntervalStep): TargetMode {
  if (step.targetPace?.trim()) return "pace";
  const hr = step.targetHR?.trim() ? parseHeartRate(step.targetHR) : null;
  if (hr) return "zone" in hr ? "zone" : "bpm";
  return "none";
}

/** Total time of the blocks when it can be known: time rows, plus distance
 *  rows at their target pace. Null as soon as one row can't be estimated. */
export function estimateRunSeconds(segments: Segment[]): number | null {
  let total = 0;
  for (const seg of segments) {
    if (seg.kind !== "endurance") continue;
    for (const iv of seg.steps) {
      for (const st of [iv.work, ...(iv.recovery ? [iv.recovery] : [])]) {
        let sec = st.durationSec ?? null;
        if (sec == null && st.distanceM && st.targetPace) {
          const p = parsePace(st.targetPace);
          if (p) sec = Math.round((st.distanceM / 1000) * ((p.fastSec + p.slowSec) / 2));
        }
        if (sec == null) return null;
        total += sec * iv.reps;
      }
    }
  }
  return total;
}
