"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import GarminConsentDialog from "@/components/GarminConsentDialog";
import {
  GARMIN_AI_CONSENT_OPEN,
  GARMIN_AI_CONSENT_TEXT,
  GARMIN_AI_CONSENT_VERSION,
  GARMIN_CONSENT_VERSION,
  garminConsentText,
} from "@/lib/garmin-consent";

type Status = "loading" | "idle" | "connecting" | "connected" | "expired" | "error" | "denied" | "in_use";

/**
 * Connect / disconnect the athlete's Garmin account.
 * Reads the outcome of the OAuth round-trip from `?garmin=` and the current
 * state from /api/garmin/status (tokens never reach the browser).
 */
export default function GarminConnectCard({
  idleText = "Ricevi gli allenamenti del coach sul tuo orologio",
  self = false,
}: {
  /** Subtitle shown while not connected. */
  idleText?: string;
  /** The coach connecting their own watch. */
  self?: boolean;
} = {}) {
  const { user } = useAuth();
  const [status, setStatus] = useState<Status>("loading");
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [aiAllowed, setAiAllowed] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    const param = new URLSearchParams(window.location.search).get("garmin");
    (async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch("/api/garmin/status", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        setAiAllowed(data.aiAllowed === true);
        if (data.connected) setStatus(data.expired ? "expired" : "connected");
        else if (param === "error") setStatus("error");
        else if (param === "denied") setStatus("denied");
        else if (param === "in_use") setStatus("in_use");
        else setStatus("idle");
      } catch {
        setStatus("idle");
      }
    })();
  }, [user]);

  const connect = async () => {
    if (!user) return;
    setBusy(true);
    setConsentError(null);
    try {
      const token = await user.getIdToken();
      const consent = await fetch("/api/garmin/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ version: GARMIN_CONSENT_VERSION }),
      });
      if (!consent.ok) {
        const data = await consent.json().catch(() => ({}));
        setConsentError(data.error ?? "Non è stato possibile registrare il consenso. Riprova.");
        return;
      }
      setAsking(false);
      setStatus("connecting");
      const res = await fetch("/api/garmin/auth", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { url, error } = await res.json();
      if (error || !url) {
        setStatus("error");
        return;
      }
      window.location.href = url;
    } catch {
      setAsking(false);
      setStatus("error");
    } finally {
      setBusy(false);
    }
  };

  const setAi = async (accept: boolean) => {
    if (!user) return;
    setBusy(true);
    setConsentError(null);
    try {
      const res = await fetch("/api/garmin/ai-consent", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ accept, version: GARMIN_AI_CONSENT_VERSION }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setConsentError(data.error ?? "Modifica non salvata. Riprova.");
        return;
      }
      setAiAllowed(accept);
      setAsking(false);
    } catch {
      setConsentError("Errore di rete: riprova.");
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!user) return;
    if (!window.confirm("Scollegare Garmin? Gli allenamenti non verranno più inviati all'orologio e non riceveremo più le tue attività.")) return;
    setBusy(true);
    try {
      const token = await user.getIdToken();
      await fetch("/api/garmin/disconnect", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      setStatus("idle");
      setAiAllowed(false);
    } finally {
      setBusy(false);
    }
  };

  if (status === "loading") return null;

  if (status === "connected") {
    return (
      <div className="card px-4 py-3 space-y-3" style={{ borderColor: "rgba(0,124,195,0.25)" }}>
      <div className="flex items-center gap-3">
        <GarminLogo />
        <p className="flex-1 text-[13px] font-semibold" style={{ color: "var(--text-primary)" }}>
          Garmin collegato
        </p>
        <button
          onClick={disconnect}
          disabled={busy}
          className="text-[11px] px-2 py-1 rounded-full font-semibold disabled:opacity-50"
          style={{ background: "var(--bg-surface-2)", color: "var(--text-faint)" }}
        >
          {busy ? "…" : "Scollega"}
        </button>
      </div>
      {/* Withdrawing stays possible even if the option is closed again. */}
      {(GARMIN_AI_CONSENT_OPEN || aiAllowed) && (
        <div className="flex items-center gap-3 text-[12px]" style={{ color: "var(--text-secondary)" }}>
          <p className="flex-1">Analisi con Claude: {aiAllowed ? "attiva" : "non attiva"}</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setConsentError(null);
              if (aiAllowed) void setAi(false);
              else setAsking(true);
            }}
            className="underline disabled:opacity-50"
          >
            {aiAllowed ? "Revoca" : "Attiva"}
          </button>
        </div>
      )}
      {consentError && !asking && <p role="alert" className="text-[12px] text-red-400">{consentError}</p>}
      {asking && (
        <GarminConsentDialog
          text={GARMIN_AI_CONSENT_TEXT}
          busy={busy}
          error={consentError}
          onAccept={() => void setAi(true)}
          onCancel={() => setAsking(false)}
        />
      )}
      </div>
    );
  }

  const subtitle =
    status === "error"
      ? "Collegamento non riuscito. Riprova."
      : status === "denied"
      ? "Autorizzazione annullata."
      : status === "in_use"
      ? "Questo Garmin è già collegato a un altro account dell'app. Accedi con quell'account, oppure scollegalo da lì e riprova."
      : status === "expired"
      ? "Collegamento scaduto: ricollega Garmin."
      : idleText;

  return (
    <>
    <button
      onClick={() => {
        setConsentError(null);
        setAsking(true);
      }}
      disabled={status === "connecting"}
      className="card w-full flex items-center gap-3 px-4 py-3 text-left active:opacity-70 transition-opacity disabled:opacity-50"
      style={{ borderColor: "rgba(0,124,195,0.2)" }}
    >
      <GarminLogo />
      <div className="flex-1 min-w-0">
        <p className="text-[13px] font-semibold" style={{ color: "var(--text-primary)" }}>
          {status === "connecting" ? "Collegamento in corso…" : "Collega Garmin"}
        </p>
        <p className="text-[11px] mt-0.5" style={{ color: "var(--text-faint)" }}>
          {subtitle}
        </p>
      </div>
      <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="var(--text-faint)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 5l7 7-7 7" />
      </svg>
    </button>
    {asking && (
      <GarminConsentDialog
        text={garminConsentText(self)}
        busy={busy}
        error={consentError}
        onAccept={connect}
        onCancel={() => setAsking(false)}
      />
    )}
    </>
  );
}

/** Neutral watch glyph — Garmin's logo is a trademark, so we don't draw it. */
function GarminLogo() {
  return (
    <svg width="28" height="28" viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="40" height="40" rx="8" fill="#007CC3" />
      <rect x="14" y="8" width="12" height="5" rx="1.5" fill="white" opacity="0.6" />
      <rect x="14" y="27" width="12" height="5" rx="1.5" fill="white" opacity="0.6" />
      <circle cx="20" cy="20" r="8" stroke="white" strokeWidth="2.5" />
      <path d="M20 16v4l2.5 2" stroke="white" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
