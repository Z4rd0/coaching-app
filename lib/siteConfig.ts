/**
 * Dati pubblici del servizio: sito, privacy policy, termini e candidatura Garmin
 * leggono tutto da qui. Per cambiare richiedente (es. passare a Run Baby Run ASD)
 * si modifica SOLO questo file.
 *
 * I campi "DA_COMPILARE" vanno riempiti prima di pubblicare: la pagina mostra un
 * avviso rosso finché ne resta anche uno.
 */
export const DA_COMPILARE = "DA_COMPILARE";

export const site = {
  appName: "Coaching App",
  /** URL pubblico di produzione, senza slash finale. */
  url: process.env.NEXT_PUBLIC_APP_URL || "https://coaching-app-dun.vercel.app",

  /** Titolare del trattamento / gestore del servizio. */
  operator: {
    /** "individual" = persona fisica, "organization" = ASD/azienda */
    kind: "individual" as "individual" | "organization",
    legalName: "Matteo Zardini",
    /** Per un'organizzazione: es. "Associazione Sportiva Dilettantistica". */
    legalForm: "",
    /** Codice fiscale / P.IVA, facoltativo per persona fisica. */
    taxId: "",
    address: "", // facoltativo: lasciato vuoto, contatto solo via email
    email: "zardini.matteo@gmail.com", // email di contatto per privacy e supporto
  },

  /** Data dell'ultima revisione dei testi legali. */
  lastUpdated: { it: "14 dicembre 2026", en: "14 December 2026" },
} as const;

export function hasPlaceholders(): boolean {
  const o = site.operator;
  return ([o.address, o.email] as string[]).some((v) => v === DA_COMPILARE);
}

export type Lang = "it" | "en";
export function pickLang(v: string | string[] | undefined): Lang {
  return v === "en" ? "en" : "it";
}
