"use client";

/**
 * Editor of a "Corsa" session: a run is a few blocks (warm-up, continuous,
 * repeats, cool-down), each with how long and how hard. Built to be quick:
 * a block starts with sensible values, fields accept what a coach would write
 * ("400", "1,5 km", "30", "3:30", "4:10"), and the Garmin preview says at once
 * whether the watch will get it.
 */
import { useEffect, useRef, useState } from "react";
import type { CardioInterval, CardioIntervalStep, EnduranceSegment, Segment, Session } from "@/types";
import {
  RUN_BLOCK_LABELS,
  estimateRunSeconds,
  formatClock,
  formatDistance,
  newRunBlock,
  paceFields,
  paceTargetFrom,
  parseClock,
  parseDistance,
  parsePaceClock,
  runBlockKind,
  targetMode,
  type RunBlockKind,
  type TargetMode,
} from "@/lib/running";
import { parseHeartRate, sessionToGarminWorkout } from "@/lib/garmin-workout";

// ─── Small controls ───────────────────────────────────────────────────────────

/** Text field that keeps what you type and commits on blur / Enter.
 *  Invalid input stays visible in red instead of being thrown away. */
function CommitInput({
  value,
  parse,
  onCommit,
  placeholder,
  className = "",
  inputMode,
}: {
  value: string;
  parse: (raw: string) => boolean;
  onCommit: (raw: string) => void;
  placeholder?: string;
  className?: string;
  inputMode?: "numeric" | "decimal" | "text";
}) {
  const [draft, setDraft] = useState(value);
  const [bad, setBad] = useState(false);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) {
      setDraft(value);
      setBad(false);
    }
  }, [value]);

  const commit = () => {
    focused.current = false;
    if (draft.trim() === value.trim()) return;
    if (!parse(draft)) {
      setBad(true);
      return;
    }
    setBad(false);
    onCommit(draft);
  };

  return (
    <input
      value={draft}
      inputMode={inputMode}
      placeholder={placeholder}
      onFocus={() => (focused.current = true)}
      onChange={(e) => {
        setDraft(e.target.value);
        if (bad) setBad(false);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
      className={`bg-slate-900 border rounded-lg px-2 py-1.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-primary min-w-0 ${
        bad ? "border-red-500" : "border-slate-600"
      } ${className}`}
    />
  );
}

function Chips<T extends string>({
  options,
  value,
  onChange,
}: {
  options: [T, string][];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex rounded-lg bg-slate-900 p-0.5 gap-0.5">
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          onClick={() => onChange(v)}
          className={`flex-1 px-2 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap transition-colors ${
            value === v ? "bg-sky-500 text-white" : "text-slate-400 hover:text-slate-200"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

// ─── Duration ─────────────────────────────────────────────────────────────────

type WorkDuration = "dist" | "time" | "open";
type RecDuration = "time" | "dist" | "hr";

const workDuration = (st: CardioIntervalStep): WorkDuration =>
  st.distanceM ? "dist" : st.durationSec ? "time" : "open";
const recDuration = (st: CardioIntervalStep): RecDuration =>
  st.untilHrBelow ? "hr" : st.distanceM ? "dist" : "time";

function withoutDuration<T extends CardioIntervalStep>(st: T): T {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { distanceM, durationSec, untilHrBelow, ...rest } = st;
  return rest as T;
}

function DurationInput({
  step,
  mode,
  onChange,
}: {
  step: CardioIntervalStep;
  mode: WorkDuration | RecDuration;
  onChange: (st: CardioIntervalStep) => void;
}) {
  if (mode === "dist") {
    return (
      <CommitInput
        value={step.distanceM ? formatDistance(step.distanceM) : ""}
        parse={(r) => parseDistance(r) != null}
        onCommit={(r) => onChange({ ...withoutDuration(step), distanceM: parseDistance(r)! })}
        placeholder="es. 400 o 1,5 km"
        inputMode="decimal"
        className="w-28"
      />
    );
  }
  if (mode === "time") {
    return (
      <CommitInput
        value={step.durationSec ? formatClock(step.durationSec) : ""}
        parse={(r) => parseClock(r) != null}
        onCommit={(r) => onChange({ ...withoutDuration(step), durationSec: parseClock(r)! })}
        placeholder="min o m:ss"
        className="w-28"
      />
    );
  }
  if (mode === "hr") {
    return (
      <label className="flex items-center gap-1 text-[11px] text-slate-400">
        FC &lt;
        <CommitInput
          value={step.untilHrBelow ? String(step.untilHrBelow) : ""}
          parse={(r) => /^\d{2,3}$/.test(r.trim()) && +r >= 40 && +r <= 230}
          onCommit={(r) => onChange({ ...withoutDuration(step), untilHrBelow: +r })}
          placeholder="130"
          inputMode="numeric"
          className="w-16"
        />
        bpm
      </label>
    );
  }
  return <span className="text-[11px] text-slate-500">finisce col tasto lap</span>;
}

// ─── Target ───────────────────────────────────────────────────────────────────

function withTarget(st: CardioIntervalStep, mode: TargetMode): CardioIntervalStep {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { targetPace, targetHR, ...rest } = st;
  if (mode === "pace") return { ...rest, targetPace: "5:00/km" };
  if (mode === "zone") return { ...rest, targetHR: "Z2" };
  if (mode === "bpm") return { ...rest, targetHR: "140-150" };
  return rest;
}

function TargetEditor({ step, onChange }: { step: CardioIntervalStep; onChange: (st: CardioIntervalStep) => void }) {
  const mode = targetMode(step);
  const pace = paceFields(step.targetPace);
  const hr = step.targetHR ? parseHeartRate(step.targetHR) : null;
  const zone = hr && "zone" in hr ? hr.zone : null;
  const range = hr && !("zone" in hr) ? hr : null;

  return (
    <div className="space-y-1.5">
      <Chips<TargetMode>
        options={[
          ["none", "Libera"],
          ["pace", "Passo"],
          ["zone", "Zona FC"],
          ["bpm", "FC bpm"],
        ]}
        value={mode}
        onChange={(m) => m !== mode && onChange(withTarget(step, m))}
      />
      {mode === "pace" && (
        <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
          <CommitInput
            value={pace.fast}
            parse={(r) => r.trim() === "" || parsePaceClock(r) != null}
            onCommit={(r) => onChange({ ...step, targetPace: paceTargetFrom(r, pace.slow) })}
            placeholder="4:05"
            className="w-16 text-center"
          />
          –
          <CommitInput
            value={pace.slow}
            parse={(r) => r.trim() === "" || parsePaceClock(r) != null}
            onCommit={(r) => onChange({ ...step, targetPace: paceTargetFrom(pace.fast, r) })}
            placeholder="4:15"
            className="w-16 text-center"
          />
          /km
          {!pace.slow && <span className="text-slate-500">(±5″)</span>}
        </div>
      )}
      {mode === "zone" && (
        <div className="flex gap-1">
          {[1, 2, 3, 4, 5].map((z) => (
            <button
              key={z}
              type="button"
              onClick={() => onChange({ ...step, targetHR: `Z${z}` })}
              className={`flex-1 py-1 rounded-md text-xs font-bold border ${
                zone === z ? "bg-sky-500 border-sky-500 text-white" : "border-slate-600 text-slate-400"
              }`}
            >
              Z{z}
            </button>
          ))}
        </div>
      )}
      {mode === "bpm" && (
        <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
          <CommitInput
            value={range ? String(range.low) : ""}
            parse={(r) => /^\d{2,3}$/.test(r.trim())}
            onCommit={(r) => onChange({ ...step, targetHR: `${r.trim()}-${range?.high ?? +r + 10}` })}
            placeholder="140"
            inputMode="numeric"
            className="w-16 text-center"
          />
          –
          <CommitInput
            value={range ? String(range.high) : ""}
            parse={(r) => /^\d{2,3}$/.test(r.trim())}
            onCommit={(r) => onChange({ ...step, targetHR: `${range?.low ?? +r - 10}-${r.trim()}` })}
            placeholder="150"
            inputMode="numeric"
            className="w-16 text-center"
          />
          bpm
        </div>
      )}
      {mode === "pace" && step.targetHR && (
        <p className="text-[10px] text-amber-300/80">
          FC {step.targetHR} resta come nota: in corsa Garmin accetta un solo target per step.
        </p>
      )}
    </div>
  );
}

// ─── One row (work + optional recovery) ───────────────────────────────────────

const REC_KINDS: ["jog" | "walk" | "stand", string][] = [
  ["jog", "Corsetta"],
  ["walk", "Cammino"],
  ["stand", "Fermo"],
];

function RowEditor({
  row,
  repeats,
  onChange,
  onRemove,
}: {
  row: CardioInterval;
  repeats: boolean;
  onChange: (r: CardioInterval) => void;
  onRemove?: () => void;
}) {
  const wMode = workDuration(row.work);
  const rec = row.recovery;

  return (
    <div className="space-y-2">
      {repeats && (
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-slate-400 w-16">Ripetute</span>
          <button type="button" onClick={() => onChange({ ...row, reps: Math.max(1, row.reps - 1) })}
            className="w-7 h-7 rounded-lg border border-slate-600 text-slate-300" aria-label="Una ripetuta in meno">−</button>
          <span className="w-8 text-center text-white font-semibold">{row.reps}</span>
          <button type="button" onClick={() => onChange({ ...row, reps: row.reps + 1 })}
            className="w-7 h-7 rounded-lg border border-slate-600 text-slate-300" aria-label="Una ripetuta in più">+</button>
          {onRemove && (
            <button type="button" onClick={onRemove} className="ml-auto text-[11px] text-slate-500 hover:text-red-400">
              Togli serie
            </button>
          )}
        </div>
      )}

      <div className="flex items-center gap-2">
        <span className="text-[11px] text-slate-400 w-16 shrink-0">{repeats ? "Lavoro" : "Durata"}</span>
        <div className="flex-1">
          <Chips<WorkDuration>
            options={[
              ["time", "Tempo"],
              ["dist", "Distanza"],
              ["open", "Libera"],
            ]}
            value={wMode}
            onChange={(m) => {
              if (m === wMode) return;
              const base = withoutDuration(row.work);
              onChange({
                ...row,
                work: m === "dist" ? { ...base, distanceM: 1000 } : m === "time" ? { ...base, durationSec: 600 } : base,
              });
            }}
          />
        </div>
      </div>
      <div className="pl-[4.5rem]">
        <DurationInput step={row.work} mode={wMode} onChange={(work) => onChange({ ...row, work })} />
      </div>
      <div className="flex items-start gap-2">
        <span className="text-[11px] text-slate-400 w-16 shrink-0 pt-1">Intensità</span>
        <div className="flex-1">
          <TargetEditor step={row.work} onChange={(work) => onChange({ ...row, work })} />
        </div>
      </div>

      {repeats && (
        <div className="space-y-1.5 pt-2 border-t border-slate-700/60">
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-slate-400 w-16 shrink-0">Recupero</span>
            <div className="flex-1">
              <Chips<RecDuration | "none">
                options={[
                  ["time", "Tempo"],
                  ["dist", "Distanza"],
                  ["hr", "Fino a FC"],
                  ["none", "No"],
                ]}
                value={rec ? recDuration(rec) : "none"}
                onChange={(m) => {
                  if (m === "none") {
                    // eslint-disable-next-line @typescript-eslint/no-unused-vars
                    const { recovery, ...rest } = row;
                    onChange(rest);
                    return;
                  }
                  const base = rec ? withoutDuration(rec) : { kind: "jog" as const };
                  onChange({
                    ...row,
                    recovery:
                      m === "dist" ? { ...base, distanceM: 200 } : m === "hr" ? { ...base, untilHrBelow: 130 } : { ...base, durationSec: 90 },
                  });
                }}
              />
            </div>
          </div>
          {rec && (
            <div className="pl-[4.5rem] flex flex-wrap items-center gap-2">
              <DurationInput
                step={rec}
                mode={recDuration(rec)}
                onChange={(r) => onChange({ ...row, recovery: { ...r, kind: rec.kind } })}
              />
              <div className="w-48">
                <Chips
                  options={REC_KINDS}
                  value={rec.kind ?? "jog"}
                  onChange={(kind) => onChange({ ...row, recovery: { ...rec, kind } })}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Block ────────────────────────────────────────────────────────────────────

const BLOCK_TINT: Record<RunBlockKind, string> = {
  warmup: "text-amber-300",
  continuous: "text-sky-300",
  intervals: "text-rose-300",
  cooldown: "text-emerald-300",
};

function BlockCard({
  seg,
  index,
  count,
  onChange,
  onMove,
  onRemove,
}: {
  seg: EnduranceSegment;
  index: number;
  count: number;
  onChange: (s: EnduranceSegment) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
}) {
  const kind = runBlockKind(seg);
  const repeats = kind === "intervals";
  const setRow = (ri: number, row: CardioInterval) =>
    onChange({ ...seg, steps: seg.steps.map((r, i) => (i === ri ? row : r)) });

  return (
    <div className="rounded-xl border border-slate-700 bg-slate-800/50 p-3 space-y-3">
      <div className="flex items-center gap-2">
        <span className={`text-xs font-bold uppercase tracking-wide ${BLOCK_TINT[kind]}`}>{RUN_BLOCK_LABELS[kind]}</span>
        <div className="ml-auto flex items-center">
          <button type="button" onClick={() => onMove(-1)} disabled={index === 0}
            className="text-slate-500 hover:text-slate-200 disabled:opacity-30 px-1.5" aria-label="Sposta su">↑</button>
          <button type="button" onClick={() => onMove(1)} disabled={index === count - 1}
            className="text-slate-500 hover:text-slate-200 disabled:opacity-30 px-1.5" aria-label="Sposta giù">↓</button>
          <button type="button" onClick={onRemove} className="text-slate-600 hover:text-red-400 px-1.5" aria-label="Elimina blocco">✕</button>
        </div>
      </div>

      {seg.steps.length === 0 && <p className="text-[11px] text-slate-500">Blocco vuoto: aggiungi una serie.</p>}
      {seg.steps.map((row, ri) => (
        <div key={ri} className={ri > 0 ? "pt-3 border-t border-slate-700" : ""}>
          <RowEditor
            row={row}
            repeats={repeats || row.reps > 1}
            onChange={(r) => setRow(ri, r)}
            onRemove={seg.steps.length > 1 ? () => onChange({ ...seg, steps: seg.steps.filter((_, i) => i !== ri) }) : undefined}
          />
        </div>
      ))}

      {repeats && (
        <button
          type="button"
          onClick={() => onChange({ ...seg, steps: [...seg.steps, newRunBlock("intervals").steps[0]] })}
          className="text-[11px] font-medium text-sky-400"
        >
          + Altra serie (es. piramide)
        </button>
      )}

      <input
        value={seg.notes ?? ""}
        onChange={(e) => onChange({ ...seg, notes: e.target.value || undefined })}
        placeholder="Nota per l'atleta (opzionale)"
        className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-primary"
      />
    </div>
  );
}

// ─── Editor ───────────────────────────────────────────────────────────────────

export default function RunningEditor({
  session,
  onChange,
}: {
  session: Session;
  onChange: (segments: Segment[]) => void;
}) {
  const segments = session.segments ?? [];
  const update = (i: number, seg: Segment) => onChange(segments.map((s, idx) => (idx === i ? seg : s)));
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= segments.length) return;
    const copy = [...segments];
    [copy[i], copy[j]] = [copy[j], copy[i]];
    onChange(copy);
  };
  const add = (kind: RunBlockKind) => {
    const block = newRunBlock(kind);
    // Warm-up goes first, cool-down last; anything else just before the cool-down.
    if (kind === "warmup") return onChange([block, ...segments]);
    const cd = segments.findIndex((s) => s.kind === "endurance" && s.purpose === "cooldown");
    if (kind === "cooldown" || cd < 0) return onChange([...segments, block]);
    onChange([...segments.slice(0, cd), block, ...segments.slice(cd)]);
  };

  const total = estimateRunSeconds(segments);
  const garmin = segments.length ? sessionToGarminWorkout({ ...session, segments }) : null;

  return (
    <div className="space-y-3 p-3 bg-sky-500/5 border border-sky-500/20 rounded-xl">
      <div className="flex items-center justify-between">
        <p className="text-[11px] text-sky-300 uppercase tracking-wide font-semibold">Corsa</p>
        {total != null && total > 0 && <span className="text-[11px] text-slate-400">≈ {Math.round(total / 60)} min</span>}
      </div>

      {segments.length === 0 && (
        <p className="text-xs text-slate-500 text-center py-2">Nessun blocco · aggiungine uno qui sotto</p>
      )}

      {segments.map((seg, i) =>
        seg.kind === "endurance" ? (
          <BlockCard
            key={seg.id}
            seg={seg}
            index={i}
            count={segments.length}
            onChange={(s) => update(i, s)}
            onMove={(d) => move(i, d)}
            onRemove={() => onChange(segments.filter((_, idx) => idx !== i))}
          />
        ) : (
          <div key={seg.id} className="flex items-center justify-between rounded-xl border border-slate-700 px-3 py-2 text-[11px] text-slate-400">
            Blocco non di corsa ({seg.kind})
            <button type="button" onClick={() => onChange(segments.filter((_, idx) => idx !== i))} className="text-slate-600 hover:text-red-400" aria-label="Elimina blocco">✕</button>
          </div>
        )
      )}

      <div className="grid grid-cols-2 gap-2">
        {(Object.keys(RUN_BLOCK_LABELS) as RunBlockKind[]).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => add(k)}
            className="py-2 text-xs text-sky-400 border border-dashed border-sky-500/30 rounded-xl hover:border-sky-500/60 transition-colors"
          >
            + {RUN_BLOCK_LABELS[k]}
          </button>
        ))}
      </div>

      {garmin &&
        (garmin.ok ? (
          <div className="text-[11px] space-y-0.5">
            <p className="text-emerald-400">✓ Pronta per Garmin · {garmin.stepCount} step</p>
            {garmin.warnings.map((w) => (
              <p key={w} className="text-amber-300">{w}</p>
            ))}
          </div>
        ) : (
          <div className="text-[11px] text-amber-300 space-y-0.5">
            <p className="font-semibold">Da sistemare prima di inviarla a Garmin:</p>
            <ul className="list-disc pl-4">
              {garmin.errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </div>
        ))}
    </div>
  );
}
