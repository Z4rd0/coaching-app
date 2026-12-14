import type { Metadata } from "next";
import Link from "next/link";
import PublicShell from "@/components/public/PublicShell";
import { pickLang, site } from "@/lib/siteConfig";

// Homepage pubblica: è il «website» indicato a Garmin. Gli utenti già loggati
// vengono mandati alla dashboard dal middleware (cookie coach-auth).

export const metadata: Metadata = {
  title: `${site.appName} — programmi di allenamento per coach e atleti`,
  description:
    "Il coach scrive il programma, l'atleta lo trova sull'orologio, il risultato torna al coach già confrontato con il pianificato.",
};

const copy = {
  it: {
    h1: "Il programma del coach, sull'orologio dell'atleta.",
    lead: `${site.appName} è un'app web per coach e atleti: il coach scrive programmi di forza, corsa a ripetute, circuiti e allenamenti ibridi, li assegna a singoli atleti o a gruppi, e segue le sedute svolte.`,
    features: [
      ["Programmi strutturati", "Sedute composte da blocchi di forza, resistenza e ripetute, riutilizzabili e assegnabili a più atleti."],
      ["Registro delle sedute", "L'atleta registra carichi, tempi e sforzo percepito; il coach vede progressi, carico e avvisi."],
      ["Allenamenti sul dispositivo", "Con il consenso dell'atleta, le sedute pianificate vengono inviate al suo account Garmin Connect e le attività svolte tornano nell'app."],
    ],
    garminTitle: "Integrazione con Garmin Connect",
    garmin: [
      "Il collegamento è facoltativo e lo avvia l'atleta, autorizzando l'app sul sito di Garmin: le credenziali Garmin non passano mai dall'app.",
      "Usiamo la Training API per inviare gli allenamenti strutturati pianificati dal coach e l'Activity API per ricevere le attività completate e confrontarle con il programma.",
      "I dati sono visibili solo all'atleta e ai suoi coach, non vengono venduti né usati per pubblicità, e l'atleta può scollegarsi in ogni momento.",
    ],
    who: "Chi siamo",
    whoText: `${site.appName} è sviluppata e gestita da ${[site.operator.legalForm, site.operator.legalName].filter(Boolean).join(" ")}, a Milano, ed è oggi usata da un gruppo ristretto di coach e atleti in fase di test.`,
    cta: "Accedi all'app",
    privacy: "Informativa privacy",
    disclaimer: "Garmin e Garmin Connect sono marchi di Garmin Ltd. o delle sue controllate. Questa app non è affiliata a Garmin.",
  },
  en: {
    h1: "The coach's plan, on the athlete's watch.",
    lead: `${site.appName} is a web app for coaches and athletes: coaches write strength, interval running, circuit and hybrid training programs, assign them to individual athletes or groups, and follow the sessions completed.`,
    features: [
      ["Structured programs", "Sessions built from strength, endurance and interval blocks, reusable and assignable to many athletes."],
      ["Session log", "Athletes log loads, times and perceived exertion; coaches see progress, training load and alerts."],
      ["Workouts on the device", "With the athlete's consent, planned sessions are sent to their Garmin Connect account and completed activities flow back into the app."],
    ],
    garminTitle: "Garmin Connect integration",
    garmin: [
      "Connecting is optional and initiated by the athlete, who authorises the app on Garmin's website: Garmin credentials never pass through the app.",
      "We use the Training API to send the structured workouts planned by the coach, and the Activity API to receive completed activities and compare them with the plan.",
      "Data is visible only to the athlete and their coaches, is never sold or used for advertising, and athletes can disconnect at any time.",
    ],
    who: "About us",
    whoText: `${site.appName} is developed and operated by ${[site.operator.legalForm, site.operator.legalName].filter(Boolean).join(" ")} in Milan, Italy, and is currently used by a small group of coaches and athletes in testing.`,
    cta: "Open the app",
    privacy: "Privacy Policy",
    disclaimer: "Garmin and Garmin Connect are trademarks of Garmin Ltd. or its subsidiaries. This app is not affiliated with Garmin.",
  },
};

export default function HomePage({ searchParams }: { searchParams: { lang?: string } }) {
  const lang = pickLang(searchParams.lang);
  const c = copy[lang];
  const q = lang === "en" ? "?lang=en" : "";

  return (
    <PublicShell lang={lang} path="/">
      <div className="space-y-12" style={{ color: "var(--text-secondary)" }}>
        <section className="space-y-5">
          <h1 className="text-3xl sm:text-4xl font-semibold leading-tight" style={{ color: "var(--text-primary)" }}>
            {c.h1}
          </h1>
          <p className="text-lg leading-relaxed">{c.lead}</p>
          <Link
            href="/auth"
            className="inline-block px-5 py-2.5 rounded-card-sm font-medium text-white"
            style={{ background: "var(--green-primary)" }}
          >
            {c.cta}
          </Link>
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          {c.features.map(([title, text]) => (
            <div key={title} className="rounded-card p-4 space-y-2" style={{ background: "var(--bg-surface-1)" }}>
              <h2 className="font-semibold" style={{ color: "var(--text-primary)" }}>{title}</h2>
              <p className="text-sm leading-relaxed">{text}</p>
            </div>
          ))}
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-semibold" style={{ color: "var(--text-primary)" }}>{c.garminTitle}</h2>
          <ul className="list-disc pl-5 space-y-2 leading-relaxed">
            {c.garmin.map((g) => <li key={g}>{g}</li>)}
          </ul>
          <p>
            <Link href={`/privacy${q}`} className="underline" style={{ color: "var(--green-primary)" }}>
              {c.privacy}
            </Link>
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-semibold" style={{ color: "var(--text-primary)" }}>{c.who}</h2>
          <p className="leading-relaxed">{c.whoText}</p>
          <p className="text-xs" style={{ color: "var(--text-faint)" }}>{c.disclaimer}</p>
        </section>
      </div>
    </PublicShell>
  );
}
