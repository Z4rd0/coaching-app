"use client";

import { useMemo, useState } from "react";
import { format } from "date-fns";
import { it } from "date-fns/locale";
import { useAuth } from "@/contexts/AuthContext";
import type { Session } from "@/types";
import { normalizeSession } from "@/lib/segments";
import { fromLocalISODate } from "@/lib/dates";
import {
  garminSyncState,
  sessionToGarminWorkout,
  workoutFingerprint,
  type GarminWorkoutSync,
} from "@/lib/garmin-workout";

export interface GarminSavedSession {
  /** The session as last saved (what the server will send), or null if new. */
  session: Session | null;
  /** Its calendar date per the SAVED program, or null if it can't be placed. */
  date: string | null;
  /** Saved Program.sport. */
  sport: string;
}

const fmtDate = (iso: string) => format(fromLocalISODate(iso), "EEE d MMM", { locale: it });

/**
 * "Invia a Garmin" row under a session in the coach's program editor.
 * The server always sends the SAVED program, so the button is disabled while
 * the session has unsaved edits — otherwise the coach would push something
 * other than what's on screen.
 */
export default function GarminSessionControl({
  session,
  saved,
  record,
  athleteId,
  programId,
  canImport,
  onSynced,
}: {
  session: Session;
  saved: GarminSavedSession;
  record: GarminWorkoutSync | null;
  athleteId: string;
  programId: string;
  canImport: boolean;
  onSynced: () => void;
}) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string; errors?: string[] } | null>(null);

  const isEndurance = useMemo(
    () => normalizeSession(session).some((s) => s.kind === "endurance"),
    [session]
  );

  const conversion = useMemo(
    () => (saved.session ? sessionToGarminWorkout(saved.session, { programSport: saved.sport }) : null),
    [saved.session, saved.sport]
  );

  const current =
    conversion?.ok && saved.date
      ? { payloadFingerprint: workoutFingerprint(conversion.workout, ""), date: saved.date }
      : null;
  const state = garminSyncState(record, current);
  const sent = !!record?.workoutId;

  // Only running-like sessions (or ones already on Garmin) get the row.
  if (!isEndurance && !sent) return null;

  const dirty =
    !saved.session || !session.id || JSON.stringify(session) !== JSON.stringify(saved.session);

  const call = async (method: "POST" | "DELETE") => {
    if (!user || !session.id) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/garmin/workout", {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify(
          method === "POST" ? { athleteId, programId, sessionId: session.id } : { athleteId, sessionId: session.id }
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ ok: false, text: data.error ?? "Errore nell'invio a Garmin", errors: data.errors });
      } else if (method === "DELETE") {
        setMessage({
          ok: true,
          text: data.garmin === false
            ? "Rimossa dall'app (l'atleta non è più collegato a Garmin: va tolta a mano da Garmin Connect)."
            : "Rimossa dal calendario Garmin.",
        });
      } else {
        setMessage({
          ok: true,
          text:
            data.status === "unchanged"
              ? "Già aggiornata su Garmin."
              : `${data.status === "created" ? "Inviata" : "Aggiornata"} su Garmin per ${fmtDate(data.date)}.`,
        });
      }
      onSynced();
    } catch {
      setMessage({ ok: false, text: "Errore di rete: riprova." });
    } finally {
      setBusy(false);
    }
  };

  const send = () => {
    if (conversion && !conversion.ok) {
      setMessage({ ok: false, text: "Questa seduta non si può inviare a Garmin:", errors: conversion.errors });
      return;
    }
    if (!saved.date) {
      setMessage({ ok: false, text: "La seduta non ha una data: imposta la data di inizio del programma." });
      return;
    }
    void call("POST");
  };

  const remove = () => {
    if (window.confirm("Rimuovere questa seduta dal calendario Garmin?")) void call("DELETE");
  };

  const btn =
    "px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors disabled:opacity-50 disabled:cursor-not-allowed";

  let status: string | null = null;
  if (state === "synced" && record?.date) status = `Su Garmin · ${fmtDate(record.date)}`;
  else if (state === "outdated") status = "Modificata dopo l'invio a Garmin";
  else if (state === "incomplete") status = "Invio a Garmin non completato";

  return (
    <div className="px-4 py-2 border-t border-slate-700/50 text-xs" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-slate-400 font-medium">Garmin</span>
        {status && (
          <span className={state === "synced" ? "text-emerald-400" : "text-amber-400"}>{status}</span>
        )}
        <div className="flex-1" />
        {!canImport ? (
          <span className="text-slate-500">Manca il permesso Garmin di importare allenamenti</span>
        ) : dirty ? (
          <span className="text-slate-500">Salva il programma per inviarla</span>
        ) : (
          <>
            {state !== "synced" && (
              <button type="button" disabled={busy} onClick={send}
                className={`${btn} border-primary/60 text-primary hover:bg-primary/10`}>
                {busy ? "Invio…" : state === "outdated" ? "Aggiorna su Garmin" : state === "incomplete" ? "Completa invio" : "Invia a Garmin"}
              </button>
            )}
            {sent && (
              <button type="button" disabled={busy} onClick={remove}
                className={`${btn} border-slate-600 text-slate-400 hover:text-red-400 hover:border-red-400/50`}>
                Rimuovi
              </button>
            )}
          </>
        )}
      </div>
      {conversion?.ok && !dirty && conversion.warnings.map((w) => (
        <p key={w} className="mt-1 text-amber-300">{w}</p>
      ))}
      {message && (
        <div className={`mt-1.5 ${message.ok ? "text-emerald-400" : "text-red-400"}`}>
          <p>{message.text}</p>
          {message.errors && message.errors.length > 0 && (
            <ul className="list-disc pl-4 mt-1 space-y-0.5">
              {message.errors.map((e) => <li key={e}>{e}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
