"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import LoadingSpinner from "@/components/LoadingSpinner";
import type { AdminAthleteProfile, AdminUser } from "@/lib/admin-users";

const ROLE: Record<AdminUser["role"], string> = {
  coach: "Coach",
  athlete: "Atleta",
  both: "Coach + atleta",
  none: "Senza ruolo",
};
const GARMIN: Record<AdminUser["garmin"], string> = {
  connected: "collegato",
  expired: "scaduto",
  none: "non collegato",
};
const PROVIDER: Record<string, string> = { "google.com": "Google", password: "email e password" };

const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("it-IT", { day: "numeric", month: "short", year: "numeric" }) : "mai";

const btn = "px-3 py-2 rounded-xl border border-slate-600 text-slate-300 text-xs font-semibold disabled:opacity-50";

export default function AdminPage() {
  const { user } = useAuth();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [profiles, setProfiles] = useState<AdminAthleteProfile[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "forbidden" | "error">("loading");
  const [search, setSearch] = useState("");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const call = useCallback(
    async (init?: RequestInit) =>
      fetch("/api/admin/users", {
        ...init,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user!.getIdToken()}` },
      }),
    [user]
  );

  const load = useCallback(async () => {
    try {
      const res = await call();
      if (!res.ok) { setState(res.status === 403 ? "forbidden" : "error"); return; }
      const data = await res.json();
      setUsers(data.users);
      setProfiles(data.profiles);
      setState("ready");
    } catch {
      setState("error");
    }
  }, [call]);

  useEffect(() => { if (user) void load(); }, [user, load]);

  const run = async (question: string | null, body: Record<string, unknown>) => {
    if (question && !window.confirm(question)) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await call({ method: "POST", body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      setNotice({ ok: res.ok, text: res.ok ? data.message : data.error ?? "Operazione non riuscita." });
      if (res.ok) await load();
    } catch {
      setNotice({ ok: false, text: "Errore di rete: riprova." });
    } finally {
      setBusy(false);
    }
  };

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter(
      (u) => (!onlyIssues || u.issues.length > 0) && (!q || `${u.name} ${u.email}`.toLowerCase().includes(q))
    );
  }, [users, search, onlyIssues]);

  if (state === "loading") return <LoadingSpinner className="min-h-screen" />;
  if (state !== "ready") {
    return (
      <p className="px-4 pt-10 text-center text-sm text-slate-400">
        {state === "forbidden" ? "Questa pagina è riservata all'amministratore." : "Impossibile caricare gli utenti. Ricarica la pagina."}
      </p>
    );
  }

  return (
    <div className="px-4 pt-6 pb-8">
      <h1 className="text-xl font-bold text-white">Utenti</h1>
      <p className="text-xs text-slate-400 mt-1 mb-4">
        {users.length} account, {users.filter((u) => u.issues.length > 0).length} da controllare
      </p>

      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Cerca per nome o email"
        aria-label="Cerca per nome o email"
        className="input-base"
      />
      <label className="flex items-center gap-2 my-3 text-xs text-slate-300">
        <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} className="accent-primary" />
        Solo da controllare
      </label>

      {notice && (
        <p role="status" className={`text-sm mb-3 ${notice.ok ? "text-primary" : "text-red-400"}`}>{notice.text}</p>
      )}

      <div className="space-y-3">
        {shown.map((u) => (
          <UserCard key={u.uid} u={u} profiles={profiles} busy={busy} run={run} />
        ))}
        {shown.length === 0 && <p className="text-sm text-slate-500 text-center py-8">Nessun utente trovato.</p>}
      </div>
    </div>
  );
}

function UserCard({
  u, profiles, busy, run,
}: {
  u: AdminUser;
  profiles: AdminAthleteProfile[];
  busy: boolean;
  run: (question: string | null, body: Record<string, unknown>) => Promise<void>;
}) {
  const [target, setTarget] = useState("");
  const who = u.email || u.name;
  const emptyCoach = !!u.coach && u.coach.athletes + u.coach.programs + u.coach.groups === 0;
  const canLink = !u.isAdmin && (u.role === "none" || emptyCoach);

  const link = () => {
    const p = profiles.find((x) => `${x.coachId}/${x.athleteId}` === target);
    if (!p) return;
    void run(
      `Collegare ${who} al profilo atleta "${p.name}"?` +
        (u.coach ? "\n\nPerderà il ruolo di coach; i suoi allenamenti passano al profilo." : "") +
        (p.athleteUid && p.athleteUid !== u.uid
          ? "\n\nL'account che usa ora questo profilo non potrà più accedervi e il suo Garmin verrà scollegato."
          : ""),
      { action: "link-athlete", uid: u.uid, coachId: p.coachId, athleteId: p.athleteId }
    );
  };

  const remove = () => {
    const typed = window.prompt(
      `Eliminare per sempre ${who}?\n\n` +
        (u.athlete ? "Spariscono anche il profilo atleta, i programmi assegnati e tutti gli allenamenti. " : "") +
        "Non si può annullare: per togliere solo l'accesso usa «Blocca accesso».\n\n" +
        `Per confermare scrivi ${u.email || u.uid}`
    );
    if (typed !== null) void run(null, { action: "delete", uid: u.uid, confirm: typed });
  };

  return (
    <div className="bg-slate-800 rounded-2xl p-4 border border-slate-700 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white truncate">{u.name || "Senza nome"}</p>
          <p className="text-xs text-slate-400 truncate">{u.email}</p>
        </div>
        <span className="shrink-0 text-xs font-semibold text-slate-300">
          {u.isAdmin ? "Admin" : ROLE[u.role]}{u.disabled && " · bloccato"}
        </span>
      </div>

      <p className="text-xs text-slate-400 leading-relaxed">
        {u.athlete && <>Atleta di {u.athlete.coachName || "coach sconosciuto"}<br /></>}
        {u.coach && <>{u.coach.athletes} atleti, {u.coach.programs} programmi, {u.coach.groups} gruppi<br /></>}
        Garmin {GARMIN[u.garmin]}<br />
        Accede con {u.providers.map((p) => PROVIDER[p] ?? p).join(", ") || "—"}<br />
        Iscrizione {day(u.createdAt)}, ultimo accesso {day(u.lastSignInAt)}
      </p>

      {u.issues.map((i) => (
        <p key={i} className="text-xs text-yellow-400">{i}</p>
      ))}

      {canLink && (
        <div className="flex gap-2">
          <select
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            aria-label={`Profilo atleta da collegare a ${who}`}
            className="flex-1 min-w-0 bg-slate-900 border border-slate-600 rounded-xl px-2 py-2 text-xs text-white"
          >
            <option value="">Collega a un profilo atleta…</option>
            {profiles.filter((p) => p.coachId !== u.uid).map((p) => (
              <option key={`${p.coachId}/${p.athleteId}`} value={`${p.coachId}/${p.athleteId}`}>
                {p.name} ({p.coachName || "coach sconosciuto"}{p.athleteUid ? "" : ", libero"})
              </option>
            ))}
          </select>
          <button type="button" disabled={busy || !target} onClick={link} className={btn}>Collega</button>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {emptyCoach && !u.isAdmin && (
          <button type="button" disabled={busy} className={btn}
            onClick={() => run(`Togliere il ruolo di coach a ${who}?`, { action: "remove-coach", uid: u.uid })}>
            Togli ruolo coach
          </button>
        )}
        {u.garmin !== "none" && (
          <button type="button" disabled={busy} className={btn}
            onClick={() => run(`Scollegare il Garmin di ${who}? Per riattivarlo dovrà ricollegarlo dall'app.`, { action: "disconnect-garmin", uid: u.uid })}>
            Scollega Garmin
          </button>
        )}
        {!u.isAdmin && (
          <button type="button" disabled={busy} className={btn}
            onClick={() => run(
              u.disabled ? `Riattivare l'accesso di ${who}?` : `Bloccare l'accesso di ${who}? I dati restano; le sessioni aperte si chiudono entro un'ora.`,
              { action: "set-disabled", uid: u.uid, disabled: !u.disabled }
            )}>
            {u.disabled ? "Riattiva accesso" : "Blocca accesso"}
          </button>
        )}
        {!u.isAdmin && (!u.coach || emptyCoach) && (
          <button type="button" disabled={busy} onClick={remove}
            className="px-3 py-2 rounded-xl border border-red-400/50 text-red-400 text-xs font-semibold disabled:opacity-50">
            Elimina
          </button>
        )}
      </div>
    </div>
  );
}
