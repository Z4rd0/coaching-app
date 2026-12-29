"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { it } from "date-fns/locale";
import { useAuth } from "@/contexts/AuthContext";
import { getActiveProgram, getLogs, getTodaySession, getUpcomingSessions, getAthletesAdherence, updateProgram } from "@/lib/firestore";
import SegmentView from "@/components/SegmentView";
import { normalizeSession } from "@/lib/segments";
import { toLocalISODate as toISODate } from "@/lib/dates";
import type { AthleteAdherence } from "@/lib/firestore";
import type { Program, Session, WorkoutLog } from "@/types";
import { SESSION_TYPE_LABELS, MOOD_LABELS } from "@/types";
import LoadingSpinner from "@/components/LoadingSpinner";
import Avatar from "@/components/Avatar";
import { sessionMeta } from "@/lib/sessionMeta";
import SessionProfile from "@/components/SessionProfile";
import { loadSummary } from "@/lib/load";
import { buildAlerts, resolveThresholds, alertRank } from "@/lib/alerts";
import Link from "next/link";
import GarminConnectCard from "@/components/GarminConnectCard";
import { logTitle } from "@/lib/log-title";

type View = "coach" | "personal";

export default function DashboardPage() {
  const { user, coach, signOut } = useAuth();
  const router = useRouter();
  const [view, setView] = useState<View>("coach");
  const [program, setProgram] = useState<Program | null>(null);
  const [recentLogs, setRecentLogs] = useState<WorkoutLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [sessionExpanded, setSessionExpanded] = useState(false);
  const [adherence, setAdherence] = useState<AthleteAdherence[]>([]);

  // Back from Garmin's consent screen (/dashboard?view=personal&garmin=…):
  // open the tab where the coach connected their own watch.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("view") === "personal") setView("personal");
  }, []);

  useEffect(() => {
    if (!user) return;
    Promise.all([
      getActiveProgram(user.uid),
      getLogs(user.uid, user.uid, 5),
      getAthletesAdherence(user.uid).catch(() => [] as AthleteAdherence[]),
    ]).then(([prog, logs, adh]) => {
      setProgram(prog);
      setRecentLogs(logs);
      setAdherence(adh);
    }).finally(() => setLoading(false));
  }, [user]);

  const todaySession = useMemo(
    () => (program ? getTodaySession(program) : null),
    [program]
  );
  // Upcoming sessions over a 14-day horizon, starting today. We drop only the
  // single session already shown in the hero card above (by reference), so any
  // EXTRA session moved onto today still appears here (and stays re-movable).
  // Memoized on `program` so the triple-nested cycle walk doesn't re-run on
  // every render (e.g. expand/collapse or view toggle).
  const upcoming = useMemo(() => {
    if (!program) return [];
    const today0 = new Date();
    today0.setHours(0, 0, 0, 0);
    return getUpcomingSessions(program, 14, today0).filter(
      (u) => u.session !== todaySession
    );
  }, [program, todaySession]);

  // One pass over the dashboard payload: load maths + alert engine per athlete.
  // Memoized because it walks every athlete's 28-day log window.
  const monitored = useMemo(() => {
    const thresholds = resolveThresholds(
      (coach?.settings as { alerts?: unknown } | undefined)?.alerts
    );
    return adherence.map((a) => {
      const load = loadSummary(a.recentLogs);
      const alerts = buildAlerts({
        logs: a.recentLogs,
        lastLogDate: a.lastLogDate,
        load,
        plannedLast7: a.plannedLast7,
        loggedLast7: a.weekSessions,
        thresholds,
      });
      return { ...a, load, alerts, rank: alertRank(alerts) };
    });
  }, [adherence, coach]);

  const oneWeekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const weekLogs = recentLogs.filter((l) => l.date.toMillis() > oneWeekAgo);
  const avgRPE =
    weekLogs.length > 0
      ? (weekLogs.reduce((s, l) => s + l.perceivedRPE, 0) / weekLogs.length).toFixed(1)
      : "—";

  const handleSignOut = async () => {
    document.cookie = "coach-auth=; path=/; max-age=0";
    await signOut();
    router.replace("/auth");
  };

  // Move a single session to another calendar day by setting its scheduledDate
  // (getTodaySession honors scheduledDate over dayOfWeek). Persists to the
  // active library program; optimistic update with revert on failure.
  const handleMoveSession = async (target: Session, newISODate: string) => {
    if (!user || !program || !newISODate) return;
    const newCycles = program.cycles.map((cycle) => ({
      ...cycle,
      weeks: cycle.weeks.map((week) => ({
        ...week,
        sessions: week.sessions.map((s) =>
          s === target ? { ...s, scheduledDate: newISODate } : s
        ),
      })),
    }));
    const previous = program;
    setProgram({ ...program, cycles: newCycles });
    try {
      await updateProgram(user.uid, program.id, { cycles: newCycles });
    } catch (err) {
      console.error("updateProgram (move session) error:", err);
      setProgram(previous);
    }
  };

  if (loading) return <LoadingSpinner className="min-h-screen" />;

  const sessionColors = todaySession ? sessionMeta(todaySession.type) : null;

  return (
    <div className="px-5 pt-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <p className="text-[13px] capitalize" style={{ color: "var(--text-muted)" }}>
            {format(new Date(), "EEEE d MMMM", { locale: it })}
          </p>
          <h1 className="text-[24px] font-bold mt-0.5" style={{ color: "var(--text-primary)" }}>
            Ciao, {coach?.name?.split(" ")[0] || "Coach"} 👋
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/settings"
            className="w-9 h-9 rounded-full flex items-center justify-center transition-opacity active:opacity-60"
            style={{ background: "var(--bg-surface-2)" }}
            aria-label="Impostazioni"
          >
            <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="var(--text-muted)" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 6h10m4 0h2M4 12h2m4 0h10M4 18h8m4 0h4" />
              <circle cx="16" cy="6" r="2" />
              <circle cx="8" cy="12" r="2" />
              <circle cx="14" cy="18" r="2" />
            </svg>
          </Link>
          <button
            onClick={handleSignOut}
            className="w-9 h-9 rounded-full flex items-center justify-center transition-opacity active:opacity-60"
            style={{ background: "var(--bg-surface-2)" }}
            aria-label="Esci"
          >
            <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="var(--text-muted)" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
              <path d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h5a2 2 0 012 2v1" />
            </svg>
          </button>
        </div>
      </div>

      {/* Segmented switch */}
      <div
        className="flex p-[3px] rounded-[12px] gap-[3px]"
        style={{ background: "var(--bg-surface-1)" }}
      >
        {(["coach", "personal"] as View[]).map((v) => {
          const active = view === v;
          return (
            <button
              key={v}
              onClick={() => setView(v)}
              className="flex-1 py-2 rounded-[10px] text-[13px] font-semibold transition-all duration-150"
              style={{
                background: active ? "var(--green-primary)" : "transparent",
                color: active ? "#fff" : "var(--text-muted)",
              }}
            >
              {v === "coach" ? "Coach" : "Il mio allenamento"}
            </button>
          );
        })}
      </div>

      {/* ── COACH VIEW ── */}
      {view === "coach" && (
        <>
          <div className="grid grid-cols-3 gap-2.5">
            <StatCard label="Atleti attivi" value={String(adherence.filter(a => daysSince(a.lastLogDate) < 7).length)} />
            {/* Athletes' sessions, not the coach's own: this card sits between
                two athlete metrics, and it used to count the coach's personal
                logs — capped at the 5 fetched for the "personal" view, so it was
                wrong twice over. The personal count lives in the other tab. */}
            <StatCard
              label="Sessioni sett."
              value={String(adherence.reduce((s, a) => s + a.weekSessions, 0))}
            />
            <StatCard
              label="Da monitorare"
              value={String(monitored.filter((a) => a.alerts.length > 0).length)}
              valueColor="var(--status-error, #EF4444)"
            />
          </div>

          {adherence.length > 0 ? (
            <section>
              <div className="flex items-center justify-between mb-3">
                <h2 className="section-label">I tuoi atleti</h2>
                <div className="flex items-center gap-3">
                  <Link href="/settings" className="text-[12px] font-semibold" style={{ color: "var(--text-muted)" }}>
                    Avvisi
                  </Link>
                  <Link href="/athletes" className="text-[12px] font-semibold" style={{ color: "var(--green-primary)" }}>
                    Tutti →
                  </Link>
                </div>
              </div>
              <div className="card overflow-hidden">
                {[...monitored]
                  // Whoever needs the coach most, first: severity, then how
                  // many things are wrong, then staleness.
                  .sort((a, b) =>
                    b.rank !== a.rank
                      ? b.rank - a.rank
                      : b.alerts.length !== a.alerts.length
                      ? b.alerts.length - a.alerts.length
                      : daysSince(b.lastLogDate) - daysSince(a.lastLogDate)
                  )
                  .map(({ athlete, weekSessions, lastLogDate, alerts, load }) => {
                    const days = daysSince(lastLogDate);
                    const inactive = alerts.length > 0;
                    return (
                      <Link
                        key={athlete.id}
                        href={`/athletes/${athlete.id}`}
                        className="flex items-center gap-3 px-4 py-3"
                        style={{ borderBottom: "1px solid var(--border-default)" }}
                      >
                        <div className="relative shrink-0">
                          <Avatar name={athlete.name} size={36} />
                          {inactive && (
                            <span
                              className="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full animate-pulse-dot"
                              style={{ background: "#EF4444", border: "2px solid var(--bg-surface-1)" }}
                            />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-[14px] font-medium truncate" style={{ color: "var(--text-primary)" }}>
                            {athlete.name}
                          </p>
                          {alerts.length > 0 ? (
                            <p className="text-[11px] mt-0.5 truncate" style={{ color: alerts[0].severity === "critical" ? "#EF4444" : "#F59E0B" }}>
                              {alerts[0].label}
                              {alerts.length > 1 && ` · +${alerts.length - 1}`}
                            </p>
                          ) : (
                            <p className="text-[11px] mt-0.5" style={{ color: "var(--text-faint)" }}>
                              {weekSessions} {weekSessions === 1 ? "sessione" : "sessioni"} · carico {load.weekLoad || "—"}
                            </p>
                          )}
                        </div>
                        <p
                          className="text-[12px] shrink-0 font-medium"
                          style={{ color: inactive ? "#EF4444" : "var(--text-faint)" }}
                        >
                          {lastLogDate === null
                            ? "mai loggato"
                            : days === 0 ? "oggi"
                            : days === 1 ? "ieri"
                            : `${days} gg fa`}
                        </p>
                      </Link>
                    );
                  })}
              </div>
            </section>
          ) : (
            <div className="card px-4 py-8 text-center">
              <p className="text-[14px] mb-3" style={{ color: "var(--text-muted)" }}>Nessun atleta ancora</p>
              <Link href="/athletes" className="text-[14px] font-semibold" style={{ color: "var(--green-primary)" }}>
                Aggiungi atleti →
              </Link>
            </div>
          )}
        </>
      )}

      {/* ── PERSONAL VIEW ── */}
      {view === "personal" && (
        <>
          <GarminConnectCard self idleText="Il mio Garmin: ricevi i tuoi allenamenti sull'orologio" />

          {program && (
            <Link
              href={`/programs/${program.id}`}
              className="card-2 flex items-center gap-3 px-4 py-3 active:opacity-80 transition-opacity"
            >
              <div className="w-9 h-9 rounded-full flex items-center justify-center shrink-0" style={{ background: "rgba(29,158,117,0.14)" }}>
                <svg width="18" height="18" fill="none" viewBox="0 0 24 24" stroke="var(--green-primary)" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01" />
                </svg>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: "var(--text-faint)" }}>
                  Programma attivo
                </p>
                <p className="text-[14px] font-semibold truncate" style={{ color: "var(--text-primary)" }}>
                  {program.name}
                </p>
              </div>
              <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="var(--text-faintest)" strokeWidth={2} className="shrink-0">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            </Link>
          )}

          <section>
            <h2 className="section-label mb-3">Sessione di oggi</h2>

            {todaySession ? (
              <div className="card-hero overflow-hidden" style={{ border: `1px solid ${sessionColors?.tint ?? "var(--border-default)"}` }}>
                <div
                  className="px-4 pt-4 pb-3 cursor-pointer active:opacity-80 transition-opacity"
                  onClick={() => setSessionExpanded((v) => !v)}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <span
                        className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold"
                        style={{ background: sessionColors?.tint, color: sessionColors?.color }}
                      >
                        {sessionColors?.icon} {SESSION_TYPE_LABELS[todaySession.type]}
                      </span>
                      <h3 className="text-[17px] font-bold mt-1.5 truncate" style={{ color: "var(--text-primary)" }}>
                        {todaySession.title}
                      </h3>
                      <div className="flex gap-4 mt-1.5 text-[12px]" style={{ color: "var(--text-muted)" }}>
                        <span>⏱ {todaySession.durationMin} min</span>
                        <span>💪 {todaySession.exercises.length} esercizi</span>
                      </div>
                    </div>
                    <div className="flex flex-col items-end shrink-0 gap-1">
                      <p className="text-[10px] font-medium uppercase" style={{ color: "var(--text-faint)" }}>RPE</p>
                      <p className="text-[28px] font-black tabular leading-none" style={{ color: sessionColors?.color ?? "var(--green-primary)" }}>
                        {todaySession.targetRPE}
                      </p>
                    </div>
                  </div>
                  <SessionProfile session={todaySession} height={30} className="mt-3" />
                  <div className="flex justify-center mt-2">
                    <svg
                      width="16" height="16"
                      className={`transition-transform duration-200 ${sessionExpanded ? "rotate-180" : ""}`}
                      fill="none" viewBox="0 0 24 24" stroke="var(--text-faintest)" strokeWidth={2}
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                    </svg>
                  </div>
                </div>

                {sessionExpanded && (normalizeSession(todaySession).length > 1 || todaySession.exercises.length > 0) && (
                  <div className="px-4 py-3 space-y-2" style={{ borderTop: "1px solid var(--border-default)" }}>
                    {/* Hybrid sessions render via the composable model (always through
                        normalizeSession); single-paradigm keep the legacy list. */}
                    {normalizeSession(todaySession).length > 1 ? (
                      <SegmentView segments={normalizeSession(todaySession)} />
                    ) : (
                    <>
                    {todaySession.exercises.map((ex, i) => (
                      <div key={i} className="flex items-baseline gap-2 text-[13px]">
                        <span className="shrink-0 w-5 text-right" style={{ color: "var(--text-faintest)" }}>{i + 1}.</span>
                        <span className="font-medium" style={{ color: "var(--text-secondary)" }}>{ex.name}</span>
                        <span style={{ color: "var(--text-faint)" }}>{ex.sets}×{ex.reps}</span>
                        {ex.load && <span style={{ color: "var(--text-faint)" }}>@ {ex.load}</span>}
                        {ex.restSeconds && (
                          <span className="ml-auto shrink-0 text-[11px]" style={{ color: "var(--text-faintest)" }}>
                            {ex.restSeconds >= 60
                              ? `${Math.floor(ex.restSeconds / 60)}m${ex.restSeconds % 60 ? (ex.restSeconds % 60) + "s" : ""}`
                              : `${ex.restSeconds}s`} rec
                          </span>
                        )}
                      </div>
                    ))}
                    </>
                    )}
                    {todaySession.notes && (
                      <p className="text-[12px] italic mt-2 pt-2" style={{ borderTop: "1px solid var(--border-default)", color: "var(--text-faint)" }}>
                        {todaySession.notes}
                      </p>
                    )}
                  </div>
                )}

                <div className="px-4 pb-4 pt-1">
                  <Link
                    href="/log"
                    className="block w-full text-center text-white font-bold py-3 rounded-xl text-[15px] transition-opacity active:opacity-80"
                    style={{ background: sessionColors?.color ?? "var(--green-primary)" }}
                  >
                    Registra allenamento
                  </Link>
                </div>
              </div>
            ) : (
              <div className="card px-4 py-5 text-center">
                {program ? (
                  <>
                    <p className="text-[14px] mb-3" style={{ color: "var(--text-muted)" }}>
                      Nessuna sessione programmata oggi 🎉
                    </p>
                    <Link href="/log" className="text-[14px] font-semibold" style={{ color: "var(--green-primary)" }}>
                      Log sessione libera →
                    </Link>
                  </>
                ) : (
                  <>
                    <p className="text-[14px] mb-3" style={{ color: "var(--text-muted)" }}>
                      Nessun programma attivo
                    </p>
                    <Link href="/programs" className="text-[14px] font-semibold" style={{ color: "var(--green-primary)" }}>
                      Crea un programma →
                    </Link>
                  </>
                )}
              </div>
            )}
          </section>

          {upcoming.length > 0 && (
            <section>
              <h2 className="section-label mb-3">Prossimi giorni</h2>
              <div className="space-y-2">
                {upcoming.map(({ date, session }, i) => (
                  <UpcomingRow
                    key={`${toISODate(date)}-${i}`}
                    date={date}
                    session={session}
                    onMove={(newISODate) => handleMoveSession(session, newISODate)}
                  />
                ))}
              </div>
            </section>
          )}

          <section>
            <h2 className="section-label mb-3">Questa settimana</h2>
            <div className="grid grid-cols-2 gap-2.5">
              <StatCard label="Allenamenti" value={String(weekLogs.length)} />
              <StatCard label="RPE medio" value={String(avgRPE)} />
            </div>
          </section>

          {recentLogs.length > 0 && (
            <section>
              <div className="flex items-center justify-between mb-3">
                <h2 className="section-label">Ultimi log</h2>
                <Link href="/history" className="text-[12px] font-semibold" style={{ color: "var(--green-primary)" }}>
                  Vedi tutti →
                </Link>
              </div>
              <div className="space-y-2">
                {recentLogs.slice(0, 3).map((log) => {
                  const tc = sessionMeta(log.plannedSession?.type ?? "");
                  return (
                    <Link
                      key={log.id}
                      href={`/history/${log.id}`}
                      className="flex items-center gap-3 card-2 px-4 py-3 active:opacity-80 transition-opacity"
                    >
                      <span className="text-xl">{MOOD_LABELS[log.mood]}</span>
                      <div className="flex-1 min-w-0">
                        <p className="text-[14px] font-medium truncate" style={{ color: "var(--text-primary)" }}>
                          {logTitle(log)}
                        </p>
                        <p className="text-[12px] mt-0.5" style={{ color: "var(--text-faint)" }}>
                          {format(log.date.toDate(), "d MMM", { locale: it })} · {log.actualDurationMin} min
                        </p>
                      </div>
                      <span className="text-[13px] font-black tabular shrink-0" style={{ color: tc.color }}>
                        {log.perceivedRPE}
                      </span>
                    </Link>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}

      <div className="h-4" />
    </div>
  );
}

function daysSince(d: Date | null): number {
  if (!d) return Infinity;
  return Math.floor((Date.now() - d.getTime()) / (24 * 60 * 60 * 1000));
}

function UpcomingRow({
  date,
  session,
  onMove,
}: {
  date: Date;
  session: Session;
  onMove: (newISODate: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const tc = sessionMeta(session.type);
  const iso = toISODate(date);
  const meta = [
    session.durationMin > 0 ? `⏱ ${session.durationMin} min` : null,
    session.exercises.length > 0 ? `💪 ${session.exercises.length} esercizi` : null,
  ].filter(Boolean).join(" · ");

  return (
    <div className="card-2 overflow-hidden">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-3 px-4 py-3 text-left transition-opacity active:opacity-80"
      >
        <div className="flex flex-col items-center justify-center shrink-0 w-10">
          <span className="text-[10px] font-semibold uppercase" style={{ color: "var(--text-faint)" }}>
            {format(date, "EEE", { locale: it })}
          </span>
          <span className="text-[19px] font-black tabular leading-none mt-0.5" style={{ color: "var(--text-primary)" }}>
            {format(date, "d")}
          </span>
        </div>
        <div className="flex-1 min-w-0">
          <span
            className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold"
            style={{ background: tc.tint, color: tc.color }}
          >
            {tc.icon} {SESSION_TYPE_LABELS[session.type]}
          </span>
          <p className="text-[14px] font-medium truncate mt-1" style={{ color: "var(--text-primary)" }}>
            {session.title}
          </p>
          {meta && (
            <p className="text-[11px] mt-0.5" style={{ color: "var(--text-faint)" }}>
              {meta}
            </p>
          )}
          <SessionProfile session={session} height={18} className="mt-1.5 opacity-80" />
        </div>
        <svg
          width="14" height="14"
          className={`shrink-0 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
          fill="none" viewBox="0 0 24 24" stroke="var(--text-faintest)" strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div className="px-4 pb-3 pt-1 space-y-3" style={{ borderTop: "1px solid var(--border-default)" }}>
          {(normalizeSession(session).length > 1 || session.exercises.length > 0 || session.notes) && (
            <div className="space-y-2 pt-2">
              {normalizeSession(session).length > 1 ? (
                <SegmentView segments={normalizeSession(session)} />
              ) : (
              session.exercises.map((ex, i) => (
                <div key={i} className="flex items-baseline gap-2 text-[13px]">
                  <span className="shrink-0 w-5 text-right" style={{ color: "var(--text-faintest)" }}>{i + 1}.</span>
                  <span className="font-medium" style={{ color: "var(--text-secondary)" }}>{ex.name}</span>
                  {ex.reps && <span style={{ color: "var(--text-faint)" }}>{ex.sets}×{ex.reps}</span>}
                  {ex.load && <span style={{ color: "var(--text-faint)" }}>@ {ex.load}</span>}
                </div>
              ))
              )}
              {session.notes && (
                <p className="text-[12px] italic" style={{ color: "var(--text-faint)" }}>
                  {session.notes}
                </p>
              )}
            </div>
          )}

          {/* Actions: log this session (on any day) / move it to another day */}
          <div className="flex items-center gap-2">
            {session.type !== "rest" && (
              <Link
                href={`/log?session=${iso}`}
                className="flex-1 text-center text-white font-semibold py-2 rounded-lg text-[13px] transition-opacity active:opacity-80"
                style={{ background: tc.color }}
              >
                Registra
              </Link>
            )}
            <label className="relative flex-1 cursor-pointer">
              <span
                className="block text-center font-semibold py-2 rounded-lg text-[13px]"
                style={{ background: "var(--bg-surface-3)", color: "var(--text-secondary)" }}
              >
                Sposta giorno
              </span>
              <input
                type="date"
                defaultValue={iso}
                onChange={(e) => e.target.value && onMove(e.target.value)}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                aria-label="Sposta a un altro giorno"
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value, valueColor }: { label: string; value: string; valueColor?: string }) {
  return (
    <div className="card px-4 py-4 flex flex-col items-center justify-center gap-1 text-center">
      <span className="text-[28px] font-black tabular leading-none" style={{ color: valueColor ?? "var(--text-primary)" }}>
        {value}
      </span>
      <span className="text-[11px]" style={{ color: "var(--text-faint)" }}>
        {label}
      </span>
    </div>
  );
}
