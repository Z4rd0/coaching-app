# Integrazione Garmin Connect — stato e piano

Accesso: **Garmin Connect Developer Program, Starter** (approvato 15/12/2026).
App nel Developer Portal: "Coaching App", API **Activity** + **Training**.
Redirect OAuth registrato: `https://coaching-app-dun.vercel.app/api/garmin/callback`.

La documentazione ufficiale (PDF) è CONFIDENZIALE: tenerla in
`docs/garmin-private/` (ignorata da git). Non copiarla nel repo, non condividerla.

## Vincoli Starter (da rispettare nel codice)
- Dati **solo push**: Garmin chiama i nostri webhook, non si può interrogare a richiesta. Niente storico.
- Max 1.000 utenti collegati, un solo client ID.
- Webhook: rispondere **200 entro 30 s, prima di elaborare**; altrimenti retry orario per 7 giorni.
- Training API Starter: 100 richieste/min per app, 200/giorno per utente.
- Token exchange e refresh **solo server**. Access token 24 h, refresh token ~3 mesi, ruota a ogni refresh.
- Se l'app offre "Scollega", va chiamato `DELETE /partner-gateway/rest/user/registration`.
- Dati Garmin **mai** usati per addestrare/valutare/migliorare modelli AI.
- Analisi AI dei dati Garmin (Claude API) dichiarata a Garmin come funzione **futura e opt-in**:
  prima di attivarla servono AI Transparency Statement in privacy policy, consenso esplicito
  separato (off di default, revocabile) e comunicazione a connect-support@developer.garmin.com.

## Fatto (branch `feat/garmin-oauth`)
- `lib/garmin.ts`: OAuth2 PKCE (verifier derivato via HMAC dallo state firmato, nessuno storage),
  token exchange/refresh, user id, permessi, delete registration, check header `garmin-client-id`.
- `lib/garmin-tokens.ts`: `athleteGarminTokens/{uid}` + indice `garminUsers/{garminUserId}` → uid
  (entrambi server-only in `firestore.rules`); refresh automatico con rotazione.
- Route: `/api/garmin/{auth,callback,status,disconnect}`,
  webhook `/api/garmin/webhook/{deregistration,permissions}`.
- UI: `components/GarminConnectCard.tsx` nella dashboard atleta.
- Test: `lib/garmin.test.ts` (PKCE con vettore RFC 7636, state, auth URL, parsing token).

## Fatto (branch `fix/garmin-run-data`): consenso e dati completi
- Consenso in-app prima dell'OAuth (`components/GarminConsentDialog.tsx`, testo e versione in
  `lib/garmin-consent.ts`), salvato in `garminConsents/{uid}` (server-only). `/api/garmin/auth`
  risponde 403 senza consenso; l'import scarta le corse degli atleti senza consenso attivo
  (`no_consent`). "Scollega" lo revoca. NON copre l'analisi AI (vedi vincoli sopra).
- Consenso AI separato (`GARMIN_AI_CONSENT_OPEN` in `lib/garmin-consent.ts`, ora `true`): acceso
  dopo l'ok di Garmin (riferito da Matteo il 23/12/2026; conservare la loro email). Campo `garminConsents/{uid}.ai`, letto
  anche da `get_athlete_logs` in coaching-mcp: senza consenso i log Garmin non arrivano a Claude.
- Programmi salvati da Claude: coaching-mcp chiama `/api/internal/garmin/sync-program` (segreto
  `MCP_SHARED_SECRET`, uguale su Vercel e Railway). La route verifica che l'atleta sia del coach, toglie
  le sedute eliminate e invia quelle dei prossimi 7 giorni.
- Altri sport (`lib/activity-sport.ts`): bici, nuoto, escursionismo, canottaggio, cardio in palestra.
  Forza e camminate restano fuori; la forza richiede prima l'unione con il log scritto a mano.
- Log: secondi esatti, dislivello, cadenza; più giri possono formare una ripetuta.

## Fatto (branch `feat/garmin-workout-push`): invio sedute di corsa al calendario
- `lib/garmin-workout.ts` (puro, testato): `sessionToGarminWorkout` converte una seduta in un
  workout single-sport RUNNING, tutto o niente (elenca ogni problema, non invia nulla).
  Mapping: ogni `EnduranceSegment` → i suoi `CardioInterval`; `reps > 1` → `WorkoutRepeatStep`
  `REPEAT_UNTIL_STEPS_CMPLT` con [lavoro, recupero]; `distanceM` → DISTANCE, `durationSec` → TIME,
  nessuno dei due → OPEN; `purpose` warmup/cooldown → WARMUP/COOLDOWN, lavoro ripetuto INTERVAL,
  singolo ACTIVE, recupero RECOVERY (`stand` → REST); passo → `PACE` in m/s (passo singolo ±5 s/km,
  low = più lento); FC → zona 1–5 o fascia bpm (singolo ±3); passo + FC → FC nella descrizione;
  `RestSegment` → REST; `NoteSegment` → descrizione del workout; corsa continua senza step →
  un unico step TIME da `durationMin`. Rifiuta forza/condizionamento, passi non /km, >100 step
  (contando anche i blocchi ripetuta), sedute non di corsa (`program.sport` o passi in min/km).
- `lib/garmin-training.ts`: client workout/schedule, `GarminApiError` (401/412/429/404) con
  messaggi per il coach. `withGarminToken` su 401 forza un refresh e ritenta una volta.
- `lib/garmin-sync.ts` + `POST|DELETE /api/garmin/workout`, `POST /api/garmin/workout/cleanup`,
  `GET /api/garmin/athlete-status` (solo coach proprietario dell'atleta).
- Record `coaches/{c}/athletes/{a}/garminWorkouts/{sessionId}`: `workoutId`, `ownerId`,
  `scheduleId`, `date`, `payloadFingerprint`, `programId`, `syncedAt`, `lockedAt`. Leggibile dal
  coach, scrivibile solo dal server (regola dedicata + esclusione dalla catch-all).
  Gli id si salvano appena Garmin li restituisce: un errore a metà riprende senza duplicati.
  Payload e data invariati → zero chiamate; cambia solo il workout → PUT workout; cambia solo la
  data → PUT schedule; workout cancellato dall'atleta su Garmin (404) → ricreato.
- 412 → messaggio "permesso revocato" e `WORKOUT_IMPORT` tolto dai permessi salvati.
  429 → messaggio con `Retry-After`. Lock di 60 s contro il doppio clic.
- UI: riga "Garmin" sotto ogni seduta di corsa nell'editor del programma atleta, solo se
  l'atleta è collegato. Invia la versione salvata; con modifiche non salvate chiede di salvare.
  Al salvataggio, le sedute eliminate che erano su Garmin vengono rimosse anche lì.
- Fix collegato: duplicare/copiare una seduta non ne copia più l'`id`.

### Da verificare con un account reale
- Il nome del target passo: la doc elenca sia `SPEED` sia "PACE (as speed in m/s)"; usiamo
  `PACE`. Se Garmin risponde 400, provare `SPEED` (costante in `buildTarget`).
- Forma della risposta di `POST /training-api/schedule/` (non documentata): `readId` accetta
  numero nudo, stringa o `{ scheduleId }`.
- Programmi di gruppo: non gestiti (invio per singolo atleta).

## Fatto (branch `feat/garmin-activity-api`): corse dal Garmin → log
- Notifica **push** (Starter non ha ping/pull): il riepilogo attività arriva nel corpo del POST,
  nessuna chiamata API né token. Il riepilogo **non contiene workoutId**.
- `POST /api/garmin/webhook/activities` (liste `activities` e `manuallyUpdatedActivities`):
  controlla `garmin-client-id`, salva ogni voce grezza in `garminActivities/{kind}:{summaryId}`
  (`create`, status `pending`; server-only nelle rules) e risponde 200. Solo un salvataggio
  fallito risponde 500, così Garmin riconsegna. L'elaborazione parte dopo la risposta
  (`waitUntil` di `@vercel/functions`, `maxDuration` 60 s).
- `GET /api/garmin/activities/process`: cron Vercel giornaliera (`vercel.json`, 04:30 UTC),
  protetta da `CRON_SECRET`, riprende `pending`/`processing` scaduti/`error`; dopo 5 tentativi `failed`.
- `lib/garmin-activity.ts` (puro, testato) + `lib/garmin-activity-sync.ts` (Firestore):
  - solo tipi corsa (Appendix A: RUNNING, TRAIL_RUNNING, TREADMILL_RUNNING, …), no parent
    multisport; il resto `ignored` e il payload viene cancellato (anche `unknown_user`/`no_owner`);
  - `garminUsers/{userId}` → uid → `athleteAccess/{uid}` (atleta) o `coaches/{uid}`
    ("Il mio allenamento", log in `coaches/{uid}/athletes/{uid}/logs`);
  - giorno locale = `startTimeInSeconds + startTimeOffsetInSeconds`;
  - seduta: sedute endurance del programma attivo (atleta, o libreria del coach) con quella
    data; con più candidate vince quella inviata a Garmin quel giorno (`garminWorkouts`), poi
    titolo = `activityName`, poi durata più vicina; nessuna → log libero cardio;
  - log `garmin_{summaryId}` (`create`, mai sovrascritto), data a mezzogiorno UTC, durata,
    FC media/max, distanza, passo m:ss, kcal, `source: { provider: "garmin", … }`,
    RPE = RPE target della seduta (5 se manca) con `rpePending: true` (tolto da
    `/api/update-log` quando l'RPE viene modificato), umore/energia 3;
  - deduplica con Strava/Tredict/manuali (che non salvano id attività): log non-Garmin dello
    stesso giorno con la stessa seduta, o log cardio libero con durata entro ±15% → `duplicate`.

- **Giri** (Activity Details, lista `activityDetails` sullo stesso webhook): il webhook calcola
  subito i giri dai campioni (`lapsFromDetails`: distanza e tempo timer per giro, passo, FC
  media/max pesata sul tempo, cadenza) e salva nella inbox solo riepilogo + giri, mai campioni
  né GPS. Summary e details arrivano in ordine qualsiasi: il log è `garmin_{activityId}`, chi
  arriva prima lo crea, chi arriva dopo aggiunge i giri se mancano (`lapsSource: "garmin"`).
  Se la seduta era già registrata a mano/da Strava senza giri, i giri Garmin vengono aggiunti
  a quel log. Meno di 2 giri → nessun giro. Limite: body > 4,5 MB (attività lunghissime)
  viene rifiutato da Vercel.

- **Giri ↔ ripetute**: la seduta pianificata, espansa (riscaldamento, ripetuta k/n, recupero
  k/n, defaticamento), è la sequenza di giri attesa. Stesso numero e giri compatibili → 1:1;
  altrimenti allineamento su distanza/tempo (corsa interrotta, giro extra); se combacia meno
  del 60% dei passi (es. autolap 1 km su ripetute) nessun abbinamento. Ogni giro salva una
  copia del passo (`Lap.planned`), il log `lapMatch`. Nel dettaglio: colonna "Previsto",
  passo colorato rispetto al target (±5 s), riepilogo ripetute (fatte, passo e FC medi).
- **Nome allenamento sull'orologio**: riassume il lavoro (`45' Z2`, `3x10' Z3 rec 2'`,
  `6x1000m @4:00 rec 1'30"`), senza riscaldamento e defaticamento; il titolo della seduta va
  nella descrizione. Gli allenamenti già inviati si aggiornano al prossimo invio.

### Passi manuali
1. Vercel → Environment Variables: `CRON_SECRET` (stringa casuale lunga). Senza, la cron è spenta.
2. ~~`firebase deploy --only firestore:rules`~~ fatto il 17/12/2026 (regola `garminActivities`).
3. API Configuration Tool (https://apis.garmin.com/tools/endpoints, login con client ID/secret):
   per **Activities**, **Manually Updated Activities** e **Activity Details** spuntare
   *Enabled*, modalità push, URL `https://coaching-app-dun.vercel.app/api/garmin/webhook/activities`
   (lo stesso per tutti e tre). Lasciare spenti Activity Files e Move IQ (non gestiti).
4. Prova: corsa vera (o attività manuale su Garmin Connect, o il Data Generator degli API tools)
   e controllo del log; in Firestore `garminActivities` lo stato di ogni push.

### Non ancora
- `segmentLogs` per blocco, programmi di gruppo e feed del gruppo, avviso nel
  form manuale "già importata da Garmin", cancellazione di `garminActivities` alla
  deregistrazione, UI per confermare l'RPE (`rpePending`).

## Da fare, in ordine
1. Push + merge su main, `firebase deploy --only firestore:rules`, prova collegamento reale.
2. API Configuration Tool (apis.garmin.com/tools): configurare i webhook di deregistrazione
   e permessi (il primo dominio passa una security review di 24–48 h).
3. Conversione completa dei segmenti (forza: serve il catalogo esercizi Garmin, Appendix B Excel).
4. ~~Activity API~~ fatto (vedi sopra): restano i passi manuali e la prova reale.
