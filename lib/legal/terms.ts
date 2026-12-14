import { site } from "@/lib/siteConfig";
import type { LegalDoc } from "./types";

const o = site.operator;
const operatorLine = [o.legalForm, o.legalName].filter(Boolean).join(" ");

export const terms: Record<"it" | "en", LegalDoc> = {
  it: {
    title: "Termini di servizio",
    intro: [
      `Questi termini regolano l'uso di ${site.appName} («il Servizio»), gestito da ${operatorLine} («noi»). Usando il Servizio li accetti.`,
    ],
    sections: [
      {
        title: "1. Cos'è il Servizio",
        blocks: [
          "Il Servizio permette ai coach di scrivere programmi di allenamento e assegnarli ai propri atleti, e agli atleti di registrare le sedute svolte. Se colleghi servizi esterni come Strava o Garmin Connect, il Servizio scambia con essi i dati descritti nell'informativa sulla privacy.",
          "Il Servizio è in fase di sviluppo (alpha): alcune funzioni possono cambiare o essere temporaneamente non disponibili.",
        ],
      },
      {
        title: "2. Account",
        blocks: [
          "Sei responsabile delle informazioni che inserisci e della riservatezza delle tue credenziali. I coach sono responsabili dei programmi che assegnano e di avere il consenso degli atleti che invitano.",
        ],
      },
      {
        title: "3. Salute e sicurezza",
        blocks: [
          "Il Servizio è uno strumento organizzativo e non sostituisce il parere di un medico. Prima di iniziare un programma di allenamento assicurati di essere in condizioni di salute idonee e in possesso della certificazione medico-sportiva richiesta. Interrompi l'attività in caso di malessere.",
        ],
      },
      {
        title: "4. Uso consentito",
        blocks: [
          "Non è consentito usare il Servizio per scopi illeciti, tentare di accedere ai dati di altri utenti, o interferire con il funzionamento del Servizio o dei servizi collegati.",
        ],
      },
      {
        title: "5. Servizi di terze parti",
        blocks: [
          "Le integrazioni con Strava, Garmin Connect e altri servizi dipendono dalla disponibilità di quei servizi e dai loro termini. Non siamo responsabili del loro funzionamento. Garmin e Garmin Connect sono marchi di Garmin Ltd. o delle sue controllate; il Servizio non è affiliato a Garmin.",
        ],
      },
      {
        title: "6. Responsabilità",
        blocks: [
          "Il Servizio è fornito «così com'è». Nei limiti consentiti dalla legge, non rispondiamo di danni indiretti o della perdita di dati derivanti dall'uso del Servizio. Restano salvi i diritti inderogabili dei consumatori.",
        ],
      },
      {
        title: "7. Chiusura dell'account",
        blocks: [
          `Puoi smettere di usare il Servizio e chiedere la cancellazione dell'account in qualsiasi momento scrivendo a ${o.email}. Possiamo sospendere account che violano questi termini.`,
        ],
      },
      {
        title: "8. Legge applicabile e modifiche",
        blocks: [
          `Questi termini sono regolati dalla legge italiana. Possiamo aggiornarli; le modifiche rilevanti saranno comunicate agli utenti. Ultimo aggiornamento: ${site.lastUpdated.it}.`,
        ],
      },
    ],
  },
  en: {
    title: "Terms of Service",
    intro: [
      `These terms govern the use of ${site.appName} (“the Service”), operated by ${operatorLine} (“we”). By using the Service you accept them.`,
    ],
    sections: [
      {
        title: "1. What the Service is",
        blocks: [
          "The Service lets coaches write training programs and assign them to their athletes, and lets athletes log the sessions they complete. If you connect external services such as Strava or Garmin Connect, the Service exchanges with them the data described in the Privacy Policy.",
          "The Service is under development (alpha): some features may change or be temporarily unavailable.",
        ],
      },
      {
        title: "2. Accounts",
        blocks: [
          "You are responsible for the information you enter and for keeping your credentials confidential. Coaches are responsible for the programs they assign and for having the consent of the athletes they invite.",
        ],
      },
      {
        title: "3. Health and safety",
        blocks: [
          "The Service is an organisational tool and does not replace medical advice. Before starting a training program make sure you are fit to do so and hold any required sports medical certificate. Stop exercising if you feel unwell.",
        ],
      },
      {
        title: "4. Acceptable use",
        blocks: [
          "You may not use the Service for unlawful purposes, attempt to access other users' data, or interfere with the operation of the Service or of connected services.",
        ],
      },
      {
        title: "5. Third-party services",
        blocks: [
          "Integrations with Strava, Garmin Connect and other services depend on those services' availability and terms. We are not responsible for their operation. Garmin and Garmin Connect are trademarks of Garmin Ltd. or its subsidiaries; the Service is not affiliated with Garmin.",
        ],
      },
      {
        title: "6. Liability",
        blocks: [
          "The Service is provided “as is”. To the extent permitted by law, we are not liable for indirect damages or data loss arising from use of the Service. Mandatory consumer rights are not affected.",
        ],
      },
      {
        title: "7. Closing your account",
        blocks: [
          `You may stop using the Service and request account deletion at any time by writing to ${o.email}. We may suspend accounts that breach these terms.`,
        ],
      },
      {
        title: "8. Governing law and changes",
        blocks: [
          `These terms are governed by Italian law. We may update them; material changes will be communicated to users. Last updated: ${site.lastUpdated.en}.`,
        ],
      },
    ],
  },
};
