/**
 * What the user accepts before connecting Garmin, shared by the dialog and the
 * server. Change the text → bump the version: whoever accepted an older one is
 * asked again at the next connection.
 */
export const GARMIN_CONSENT_VERSION = "2026-12-18";

export interface GarminConsent {
  version: string;
  /** Epoch ms. */
  acceptedAt: number;
  /** Set when the user disconnects; the record stays as proof. */
  withdrawnAt?: number | null;
  /** Separate and optional: Claude may read the Garmin data. */
  ai?: { version: string; acceptedAt: number; withdrawnAt?: number | null } | null;
}

export const GARMIN_AI_CONSENT_VERSION = "2026-12-18";
/**
 * Whether users can give the AI consent. On since Garmin, told as agreed in
 * the developer application, gave its OK (December 2026) — see
 * GARMIN_INTEGRAZIONE.md. Switching it off stops new consents only: those
 * already given stay valid until withdrawn.
 */
export const GARMIN_AI_CONSENT_OPEN: boolean = true;

/** The coaching-mcp server applies this same rule to get_athlete_logs. */
export const isAiAllowed = (c: GarminConsent | null | undefined): boolean =>
  !!c?.ai?.acceptedAt && !c.ai.withdrawnAt;

export const GARMIN_AI_CONSENT_TEXT: ConsentText = {
  title: "Analisi con Claude (facoltativa)",
  points: [
    "Il coach può chiedere a Claude, un assistente di intelligenza artificiale di Anthropic, di leggere gli allenamenti arrivati da Garmin per analizzarli.",
    "Claude riceve data, durata, distanza, passo, frequenza cardiaca, cadenza, dislivello, calorie e giri.",
    "Claude può sbagliare: le sue risposte aiutano il coach, che resta responsabile delle decisioni sugli allenamenti.",
    "Se non accetti non cambia nient'altro. Puoi revocare quando vuoi: da quel momento Claude non riceve più questi dati.",
  ],
  checkbox: "Acconsento a far leggere a Claude i miei dati Garmin, compresa la frequenza cardiaca.",
};

/** Given and not withdrawn. An older version still covers a connection made
 *  under it: the new text is asked only when connecting. */
export const isConsentActive = (c: GarminConsent | null | undefined): boolean =>
  !!c?.acceptedAt && !c.withdrawnAt;

export const coversNewConnection = (c: GarminConsent | null | undefined): boolean =>
  isConsentActive(c) && c!.version === GARMIN_CONSENT_VERSION;

export interface ConsentText {
  title: string;
  points: string[];
  checkbox: string;
}

export function garminConsentText(self: boolean): ConsentText {
  const data =
    "data, distanza, durata, passo o velocità, frequenza cardiaca, cadenza, dislivello, calorie e giri";
  return self
    ? {
        title: "Prima di collegare Garmin",
        points: [
          "Le sedute di corsa del tuo programma vengono inviate al tuo Garmin.",
          `Corsa, bici, nuoto, escursionismo, canottaggio e cardio in palestra arrivano nell'app con questi dati: ${data}.`,
          "Puoi scollegare Garmin quando vuoi: da quel momento non riceviamo più nulla.",
        ],
        checkbox:
          "Acconsento al trattamento dei miei dati di allenamento, compresa la frequenza cardiaca, per le finalità indicate.",
      }
    : {
        title: "Condividi gli allenamenti con il tuo coach",
        points: [
          "Le sedute di corsa preparate dal tuo coach vengono inviate al tuo Garmin.",
          `Corsa, bici, nuoto, escursionismo, canottaggio e cardio in palestra arrivano nell'app, anche se fuori programma, con questi dati: ${data}.`,
          "Il tuo coach vede questi dati e li usa per seguire i tuoi allenamenti.",
          "Puoi scollegare Garmin quando vuoi: da quel momento non riceviamo più nulla.",
        ],
        checkbox:
          "Acconsento al trattamento dei miei dati di allenamento, compresa la frequenza cardiaca, e a renderli visibili al mio coach.",
      };
}
