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

## Da fare, in ordine
1. Push + merge su main, `firebase deploy --only firestore:rules`, prova collegamento reale.
2. API Configuration Tool (apis.garmin.com/tools): configurare i webhook di deregistrazione
   e permessi (il primo dominio passa una security review di 24–48 h).
3. Training API: convertire una seduta di corsa (`Session.segments[]`) in workout Garmin,
   `POST /workoutportal/workout/v2` + `POST /training-api/schedule/` con la data.
   Andature come velocità in m/s. Limiti: 100 step per singolo sport; MULTI_SPORT 25 segmenti/250 step.
   Salvare il mapping sessione ↔ workoutId/scheduleId per update/delete. Gestire 412 (permesso
   WORKOUT_IMPORT revocato) e 429.
4. Conversione completa dei segmenti (forza: serve il catalogo esercizi Garmin, Appendix B Excel).
5. Activity API: webhook attività che salva subito il payload grezzo e risponde 200;
   elaborazione separata → log dell'atleta.
