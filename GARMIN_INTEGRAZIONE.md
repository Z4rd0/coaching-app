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

## Da fare, in ordine
1. Push + merge su main, `firebase deploy --only firestore:rules`, prova collegamento reale.
2. API Configuration Tool (apis.garmin.com/tools): configurare i webhook di deregistrazione
   e permessi (il primo dominio passa una security review di 24–48 h).
3. Conversione completa dei segmenti (forza: serve il catalogo esercizi Garmin, Appendix B Excel).
4. Activity API: webhook attività che salva subito il payload grezzo e risponde 200;
   elaborazione separata → log dell'atleta.
