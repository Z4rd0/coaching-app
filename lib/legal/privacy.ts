import { site } from "@/lib/siteConfig";
import type { LegalDoc } from "./types";

const o = site.operator;
const operatorLine = [o.legalForm, o.legalName].filter(Boolean).join(" ");
const operatorFull = [
  operatorLine,
  o.taxId ? `C.F./P.IVA ${o.taxId}` : "",
  o.address,
  o.email,
]
  .filter(Boolean)
  .join(" — ");

export const privacy: Record<"it" | "en", LegalDoc> = {
  it: {
    title: "Informativa sulla privacy",
    intro: [
      `Questa informativa spiega come ${site.appName} («il Servizio») tratta i dati personali di coach e atleti, ai sensi del Regolamento (UE) 2016/679 («GDPR») e del D.Lgs. 196/2003.`,
    ],
    sections: [
      {
        title: "1. Titolare del trattamento",
        blocks: [
          `Titolare: ${operatorFull}.`,
          `Per qualsiasi richiesta sulla privacy scrivi a ${o.email}.`,
        ],
      },
      {
        title: "2. Quali dati trattiamo",
        blocks: [
          [
            "Dati dell'account: nome, indirizzo email, ruolo (coach o atleta), immagine del profilo se usi l'accesso con Google.",
            "Dati di allenamento inseriti nel Servizio: programmi, sedute pianificate, registri delle sedute svolte, carichi, ripetizioni, tempi, sforzo percepito (RPE), note e commenti del coach.",
            "Parametri dell'atleta inseriti per personalizzare gli allenamenti: per esempio frequenza cardiaca massima e a riposo, passo di soglia, zone di allenamento.",
            "Dati da servizi collegati, solo se scegli di collegarli (Strava, Garmin Connect): attività svolte con tipo, data, durata, distanza, passo, frequenza cardiaca, potenza, cadenza, dislivello, calorie, giri e, se presenti, dati di posizione GPS.",
            "Dati tecnici minimi necessari al funzionamento: identificativi di sessione e registri tecnici del server.",
          ],
          "Alcuni di questi dati, come la frequenza cardiaca, possono essere considerati dati relativi alla salute (art. 9 GDPR). Li trattiamo solo con il tuo consenso esplicito, che dai al momento del collegamento del servizio esterno o dell'inserimento dei dati, e solo per le finalità sotto indicate.",
        ],
      },
      {
        title: "3. Perché li trattiamo e su quale base",
        blocks: [
          [
            "Fornire il Servizio: creare e assegnare programmi, registrare sedute, mostrare al coach i progressi dei propri atleti. Base: esecuzione del contratto (art. 6.1.b) e, per i dati di salute, consenso esplicito (art. 9.2.a).",
            "Sincronizzare i servizi che colleghi: inviare gli allenamenti pianificati al tuo dispositivo e ricevere le attività svolte. Base: consenso (art. 6.1.a e 9.2.a), revocabile in ogni momento.",
            "Inviare email di servizio (inviti, avvisi sulle sedute). Base: esecuzione del contratto.",
            "Sicurezza e prevenzione degli abusi. Base: legittimo interesse (art. 6.1.f).",
          ],
          "Non vendiamo i tuoi dati, non li usiamo per pubblicità e non creiamo profili a fini commerciali.",
        ],
      },
      {
        title: "4. Integrazione con Garmin Connect",
        blocks: [
          "Il collegamento con Garmin Connect è facoltativo e lo avvii tu, autorizzando il Servizio direttamente sul sito di Garmin. Le tue credenziali Garmin non vengono mai inserite né conservate nel Servizio.",
          [
            "Prima del collegamento ti chiediamo il consenso esplicito al trattamento di questi dati e, se sei un atleta, alla loro visibilità al tuo coach. Registriamo la data e la versione del testo accettato. Scollegando Garmin revochi il consenso.",
            "Con la tua autorizzazione inviamo al tuo account Garmin Connect gli allenamenti strutturati pianificati dal tuo coach, così che compaiano sul tuo dispositivo.",
            "Riceviamo da Garmin le attività che completi, per registrarle e confrontarle con quanto pianificato. Sono visibili a te e ai coach a cui hai dato accesso nel Servizio.",
            "Riceviamo solo i dati per cui hai dato il permesso su Garmin Connect e li usiamo solo per le finalità descritte in questa informativa.",
            "Puoi revocare l'autorizzazione in qualsiasi momento dalle impostazioni del Servizio o dalle impostazioni di Garmin Connect. Alla revoca smettiamo di ricevere dati, eliminiamo i token di accesso e, entro 30 giorni o prima su tua richiesta, cancelliamo i dati ricevuti da Garmin.",
            "I dati provenienti da Garmin non vengono inviati a inserzionisti o a broker di dati. Non vengono inviati a servizi di intelligenza artificiale, salvo che tu dia il consenso separato e facoltativo descritto qui sotto.",
          ],
          "Trasparenza sull'intelligenza artificiale. Se e quando la funzione è disponibile, puoi acconsentire, con una scelta separata e disattivata in partenza, a che il tuo coach faccia leggere a Claude, un assistente di intelligenza artificiale di Anthropic, i tuoi allenamenti ricevuti da Garmin: data, durata, distanza, passo o velocità, frequenza cardiaca, cadenza, dislivello, calorie e giri. Serve ad aiutare il coach ad analizzare gli allenamenti. Le risposte possono contenere errori e non sostituiscono il giudizio del coach; nessuna decisione è presa in modo automatizzato. Noi non usiamo i dati Garmin per addestrare, valutare o migliorare modelli di intelligenza artificiale. Puoi rifiutare o revocare in qualsiasi momento dalla scheda Garmin nell'app, senza effetti sul resto del Servizio: da quel momento Claude non riceve più questi dati.",
          "Garmin e Garmin Connect sono marchi di Garmin Ltd. o delle sue controllate. Il Servizio non è affiliato a Garmin. Il trattamento dei dati da parte di Garmin è regolato dall'informativa privacy di Garmin.",
        ],
      },
      {
        title: "5. Chi riceve i dati",
        blocks: [
          "I dati sono visibili a te e, per gli atleti, ai coach a cui l'atleta è collegato. Per far funzionare il Servizio ci affidiamo a fornitori che agiscono come responsabili del trattamento, vincolati da accordi conformi all'art. 28 GDPR:",
          [
            "Google Firebase (Google Ireland Ltd. / Google LLC): autenticazione e database.",
            "Vercel Inc.: hosting dell'applicazione web.",
            "Resend: invio delle email di servizio.",
            "Anthropic PBC: usato quando un coach importa un programma da testo o file, oppure collega il proprio Claude al Servizio. In questo secondo caso Claude può leggere programmi e registri degli allenamenti degli atleti di quel coach, esclusi quelli ricevuti da Garmin senza il consenso separato descritto al punto 4 e i dati delle attività importate da Strava.",
            "Strava e Garmin: solo se colleghi i rispettivi account, per lo scambio dei dati descritto sopra.",
          ],
        ],
      },
      {
        title: "6. Trasferimenti fuori dall'UE",
        blocks: [
          "Alcuni fornitori hanno sede o infrastrutture negli Stati Uniti. In questi casi il trasferimento avviene sulla base del EU-U.S. Data Privacy Framework, dove il fornitore vi aderisce, o delle Clausole Contrattuali Standard approvate dalla Commissione europea.",
        ],
      },
      {
        title: "7. Per quanto tempo conserviamo i dati",
        blocks: [
          [
            "Dati dell'account e di allenamento: finché l'account è attivo. Alla cancellazione dell'account li eliminiamo entro 30 giorni, salvo obblighi di legge.",
            "Dati da servizi collegati: finché il collegamento è attivo; dopo la revoca, come indicato al punto 4.",
            "Registri tecnici: per il tempo limitato necessario a sicurezza e diagnosi.",
          ],
        ],
      },
      {
        title: "8. I tuoi diritti",
        blocks: [
          `Puoi chiedere in qualsiasi momento accesso, rettifica, cancellazione, limitazione, portabilità dei dati e opporti al trattamento, oltre a revocare il consenso senza pregiudicare la liceità del trattamento precedente. Scrivi a ${o.email}: rispondiamo entro un mese.`,
          "Hai anche il diritto di proporre reclamo al Garante per la protezione dei dati personali (www.garanteprivacy.it).",
        ],
      },
      {
        title: "9. Sicurezza",
        blocks: [
          "I dati viaggiano su connessioni cifrate (HTTPS). L'accesso ai dati è limitato da regole di sicurezza per utente. I token di accesso ai servizi collegati sono conservati in aree non accessibili dal browser e usati solo dal server.",
        ],
      },
      {
        title: "10. Minori",
        blocks: [
          "Il Servizio non è destinato a minori di 14 anni. Un minore di 14 anni può usarlo solo tramite un account gestito con il consenso di chi esercita la responsabilità genitoriale.",
        ],
      },
      {
        title: "11. Cookie",
        blocks: [
          "Usiamo solo cookie e archiviazione locale tecnici, necessari per mantenere l'accesso. Non usiamo cookie di profilazione o di terze parti a fini pubblicitari.",
        ],
      },
      {
        title: "12. Modifiche",
        blocks: [
          `Possiamo aggiornare questa informativa. La data dell'ultima revisione è indicata in fondo alla pagina; in caso di modifiche rilevanti avviseremo gli utenti nel Servizio o via email. Ultimo aggiornamento: ${site.lastUpdated.it}.`,
        ],
      },
    ],
  },

  en: {
    title: "Privacy Policy",
    intro: [
      `This policy explains how ${site.appName} (“the Service”) processes the personal data of coaches and athletes under Regulation (EU) 2016/679 (“GDPR”) and Italian Legislative Decree 196/2003.`,
    ],
    sections: [
      {
        title: "1. Data controller",
        blocks: [
          `Controller: ${operatorFull}.`,
          `For any privacy request, write to ${o.email}.`,
        ],
      },
      {
        title: "2. Data we process",
        blocks: [
          [
            "Account data: name, email address, role (coach or athlete), profile picture if you sign in with Google.",
            "Training data entered in the Service: programs, planned sessions, logs of completed sessions, loads, reps, times, rating of perceived exertion (RPE), notes and coach comments.",
            "Athlete parameters entered to personalise workouts, such as maximum and resting heart rate, threshold pace and training zones.",
            "Data from connected services, only if you choose to connect them (Strava, Garmin Connect): completed activities with type, date, duration, distance, pace, heart rate, power, cadence, elevation, calories, laps and, where available, GPS location data.",
            "Minimal technical data needed to run the Service: session identifiers and server logs.",
          ],
          "Some of this data, such as heart rate, may be considered health data (Art. 9 GDPR). We process it only with your explicit consent, given when you connect the external service or enter the data, and only for the purposes below.",
        ],
      },
      {
        title: "3. Why we process it and on what legal basis",
        blocks: [
          [
            "To provide the Service: creating and assigning programs, logging sessions, showing coaches their athletes' progress. Basis: performance of a contract (Art. 6.1.b) and, for health data, explicit consent (Art. 9.2.a).",
            "To sync the services you connect: sending planned workouts to your device and receiving completed activities. Basis: consent (Art. 6.1.a and 9.2.a), which you can withdraw at any time.",
            "To send service emails (invitations, session reminders). Basis: performance of a contract.",
            "Security and abuse prevention. Basis: legitimate interest (Art. 6.1.f).",
          ],
          "We do not sell your data, use it for advertising, or build commercial profiles.",
        ],
      },
      {
        title: "4. Garmin Connect integration",
        blocks: [
          "Connecting Garmin Connect is optional and initiated by you, by authorising the Service directly on Garmin's website. Your Garmin credentials are never entered into or stored by the Service.",
          [
            "Before connecting, we ask for your explicit consent to process this data and, if you are an athlete, to make it visible to your coach. We record the date and the version of the text you accepted. Disconnecting Garmin withdraws your consent.",
            "With your authorisation, we send the structured workouts planned by your coach to your Garmin Connect account so they appear on your device.",
            "We receive the activities you complete from Garmin, to log them and compare them with the plan. They are visible to you and to the coaches you have given access to in the Service.",
            "We receive only the data you have permitted in Garmin Connect and use it only for the purposes described in this policy.",
            "You can revoke the authorisation at any time from the Service settings or from your Garmin Connect settings. On revocation we stop receiving data, delete the access tokens and, within 30 days or sooner on request, delete the data received from Garmin.",
            "Data received from Garmin is not sent to advertisers or data brokers. It is not sent to artificial intelligence services unless you give the separate, optional consent described below.",
          ],
          "AI transparency. If and when the feature is available, you may consent, through a separate choice that is off by default, to your coach having Claude, an artificial intelligence assistant by Anthropic, read your workouts received from Garmin: date, duration, distance, pace or speed, heart rate, cadence, elevation, calories and laps. The purpose is to help the coach analyse your training. Answers may contain errors and do not replace the coach's judgement; no automated decisions are made. We do not use Garmin data to train, evaluate or improve artificial intelligence models. You can refuse or withdraw at any time from the Garmin card in the app, with no effect on the rest of the Service: from then on Claude no longer receives this data.",
          "Garmin and Garmin Connect are trademarks of Garmin Ltd. or its subsidiaries. The Service is not affiliated with Garmin. Garmin's own processing of your data is governed by Garmin's privacy policy.",
        ],
      },
      {
        title: "5. Who receives the data",
        blocks: [
          "Data is visible to you and, for athletes, to the coaches the athlete is connected to. To run the Service we rely on providers acting as processors under agreements compliant with Art. 28 GDPR:",
          [
            "Google Firebase (Google Ireland Ltd. / Google LLC): authentication and database.",
            "Vercel Inc.: web application hosting.",
            "Resend: delivery of service emails.",
            "Anthropic PBC: used when a coach imports a program from text or a file, or connects their own Claude to the Service. In the latter case Claude can read that coach's programs and their athletes' workout logs, except those received from Garmin without the separate consent described in section 4 and the data of activities imported from Strava.",
            "Strava and Garmin: only if you connect those accounts, for the data exchange described above.",
          ],
        ],
      },
      {
        title: "6. Transfers outside the EU",
        blocks: [
          "Some providers are based in or use infrastructure in the United States. Such transfers rely on the EU-U.S. Data Privacy Framework where the provider is certified, or on the Standard Contractual Clauses approved by the European Commission.",
        ],
      },
      {
        title: "7. Retention",
        blocks: [
          [
            "Account and training data: while the account is active. When an account is deleted we erase it within 30 days, unless the law requires otherwise.",
            "Data from connected services: while the connection is active; after revocation, as described in section 4.",
            "Technical logs: for the limited time needed for security and diagnostics.",
          ],
        ],
      },
      {
        title: "8. Your rights",
        blocks: [
          `You may at any time request access, rectification, erasure, restriction, portability, object to processing, and withdraw consent without affecting prior lawful processing. Write to ${o.email}; we reply within one month.`,
          "You also have the right to lodge a complaint with the Italian Data Protection Authority (Garante per la protezione dei dati personali, www.garanteprivacy.it).",
        ],
      },
      {
        title: "9. Security",
        blocks: [
          "Data travels over encrypted connections (HTTPS). Access is restricted by per-user security rules. Access tokens for connected services are stored in areas unreachable from the browser and used only server-side.",
        ],
      },
      {
        title: "10. Children",
        blocks: [
          "The Service is not intended for children under 14. A child under 14 may use it only through an account managed with the consent of a parent or guardian.",
        ],
      },
      {
        title: "11. Cookies",
        blocks: [
          "We use only technical cookies and local storage needed to keep you signed in. We do not use profiling or third-party advertising cookies.",
        ],
      },
      {
        title: "12. Changes",
        blocks: [
          `We may update this policy. The last revision date is shown below; for material changes we will notify users in the Service or by email. Last updated: ${site.lastUpdated.en}.`,
        ],
      },
    ],
  },
};
