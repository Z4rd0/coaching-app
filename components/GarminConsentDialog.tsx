"use client";

import { useEffect, useRef, useState } from "react";
import type { ConsentText } from "@/lib/garmin-consent";

/** One consent, its box unticked. A native <dialog> traps focus and
 *  closes on Esc by itself. */
export default function GarminConsentDialog({
  text,
  busy,
  error,
  onAccept,
  onCancel,
}: {
  text: ConsentText;
  busy: boolean;
  error?: string | null;
  onAccept: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby="garmin-consent-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
      className="fixed inset-0 m-auto h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-slate-700 bg-slate-800 p-5 backdrop:bg-black/70"
      style={{ color: "var(--text-primary)" }}
    >
      <h2 id="garmin-consent-title" className="text-base font-bold">
        {text.title}
      </h2>
      <ul className="mt-3 space-y-2 list-disc pl-4 text-[13px] leading-snug" style={{ color: "var(--text-secondary)" }}>
        {text.points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      <label className="mt-4 flex items-start gap-3 text-[13px] leading-snug cursor-pointer">
        <input
          type="checkbox"
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
          className="mt-0.5 h-5 w-5 shrink-0"
        />
        <span>{text.checkbox}</span>
      </label>
      <a href="/privacy" target="_blank" rel="noopener" className="mt-3 inline-block text-[12px] underline" style={{ color: "var(--text-faint)" }}>
        Leggi l&apos;informativa privacy
      </a>
      {error && <p role="alert" className="mt-3 text-[12px] text-red-400">{error}</p>}
      <div className="mt-5 flex gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="flex-1 rounded-xl py-2.5 text-[13px] font-semibold disabled:opacity-50"
          style={{ background: "var(--bg-surface-2)", color: "var(--text-primary)" }}
        >
          Annulla
        </button>
        <button
          type="button"
          onClick={onAccept}
          disabled={!accepted || busy}
          className="flex-1 rounded-xl py-2.5 text-[13px] font-semibold text-white disabled:opacity-40"
          style={{ background: "#007CC3" }}
        >
          {busy ? "Attendi…" : "Accetta e continua"}
        </button>
      </div>
    </dialog>
  );
}
