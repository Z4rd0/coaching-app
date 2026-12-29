/**
 * Garmin token storage — SERVER-ONLY (Firebase Admin SDK).
 *
 * Same rule as Strava/Tredict (AUDIT ALTO-1): tokens live in a top-level
 * collection no client can read (`allow read, write: if false`).
 *
 *   athleteGarminTokens/{uid}      tokens + garminUserId + granted permissions
 *   garminUsers/{garminUserId}     → { uid }   reverse index for webhooks,
 *                                              which identify users only by
 *                                              Garmin's userId
 *   garminConsents/{uid}           what the user accepted before connecting,
 *                                  kept (withdrawn) after disconnecting.
 *                                  No rule matches it: closed to every client
 */
import { FieldValue } from "firebase-admin/firestore";
import { getAdminDb } from "./firebase-admin";
import { refreshGarminToken, type GarminTokens } from "./garmin";
import { GARMIN_AI_CONSENT_VERSION, GARMIN_CONSENT_VERSION, isAiAllowed, type GarminConsent } from "./garmin-consent";

export interface StoredGarminConnection extends GarminTokens {
  garminUserId: string;
  /** As granted by the athlete, e.g. ["ACTIVITY_EXPORT", "WORKOUT_IMPORT"]. */
  permissions: string[];
  connectedAt: number;
}

const tokenDocRef = (uid: string) => getAdminDb().collection("athleteGarminTokens").doc(uid);
const userIndexRef = (garminUserId: string) =>
  getAdminDb().collection("garminUsers").doc(garminUserId);

const consentRef = (uid: string) => getAdminDb().collection("garminConsents").doc(uid);

export async function getGarminConsent(uid: string): Promise<GarminConsent | null> {
  const snap = await consentRef(uid).get();
  return snap.exists ? (snap.data() as GarminConsent) : null;
}

export async function saveGarminConsent(uid: string): Promise<void> {
  await consentRef(uid).set({
    version: GARMIN_CONSENT_VERSION,
    acceptedAt: Date.now(),
    withdrawnAt: null,
  } satisfies GarminConsent);
}

/** Merged: someone who connected before consents were recorded has no base
 *  record, and withdrawing must keep when it was given. */
export async function setGarminAiConsent(uid: string, accept: boolean): Promise<void> {
  if (accept) {
    await consentRef(uid).set(
      { ai: { version: GARMIN_AI_CONSENT_VERSION, acceptedAt: Date.now(), withdrawnAt: null } },
      { merge: true }
    );
  } else if (isAiAllowed(await getGarminConsent(uid))) {
    await consentRef(uid).update({ "ai.withdrawnAt": Date.now() });
  }
}

/** Disconnecting withdraws both consents, so a new connection asks again. */
async function withdrawGarminConsent(uid: string): Promise<void> {
  const consent = await getGarminConsent(uid);
  if (!consent) return;
  const now = Date.now();
  await consentRef(uid).update({
    withdrawnAt: now,
    ...(isAiAllowed(consent) ? { "ai.withdrawnAt": now } : {}),
  });
}

/** That Garmin account already feeds another app user. */
export class GarminAccountInUseError extends Error {
  constructor() {
    super("Garmin account already linked to another user");
    this.name = "GarminAccountInUseError";
  }
}

/** One Garmin account feeds one app user. A working link of another account is
 *  never taken over silently: its owner would stop receiving workouts without
 *  knowing why. They disconnect there first (or an admin does it). */
export async function saveGarminConnection(
  uid: string,
  conn: StoredGarminConnection
): Promise<void> {
  const db = getAdminDb();
  const index = await userIndexRef(conn.garminUserId).get();
  const previousUid = index.exists ? (index.data()?.uid as string | undefined) : undefined;

  const batch = db.batch();
  if (previousUid && previousUid !== uid) {
    const previous = await getGarminConnection(previousUid);
    if (previous && Date.now() < previous.refreshExpiresAt) throw new GarminAccountInUseError();
    // Expired leftover: nothing to protect.
    batch.delete(tokenDocRef(previousUid));
  }
  batch.set(tokenDocRef(uid), conn);
  batch.set(userIndexRef(conn.garminUserId), { uid });
  await batch.commit();
}

export async function getGarminConnection(uid: string): Promise<StoredGarminConnection | null> {
  const snap = await tokenDocRef(uid).get();
  return snap.exists ? (snap.data() as StoredGarminConnection) : null;
}

export async function uidForGarminUser(garminUserId: string): Promise<string | null> {
  const snap = await userIndexRef(garminUserId).get();
  return snap.exists ? ((snap.data()?.uid as string) ?? null) : null;
}

/**
 * A usable access token, refreshing it when it's about to expire. Garmin
 * rotates the refresh token on every refresh, so the new one is saved at once.
 * Returns null when the athlete isn't connected or the refresh token expired
 * (they must connect again).
 */
export async function getValidGarminAccessToken(uid: string): Promise<string | null> {
  const conn = await getGarminConnection(uid);
  if (!conn) return null;
  if (Date.now() < conn.expiresAt) return conn.accessToken;
  if (Date.now() >= conn.refreshExpiresAt) return null;

  const fresh = await refreshGarminToken(conn.refreshToken);
  await tokenDocRef(uid).set(fresh, { merge: true });
  return fresh.accessToken;
}

/** Refresh now, even if our clock says the access token is still valid —
 *  for when Garmin answers 401 anyway (revoked or rotated elsewhere). */
async function forceRefreshGarminToken(uid: string): Promise<string | null> {
  const conn = await getGarminConnection(uid);
  if (!conn || Date.now() >= conn.refreshExpiresAt) return null;
  try {
    const fresh = await refreshGarminToken(conn.refreshToken);
    await tokenDocRef(uid).set(fresh, { merge: true });
    return fresh.accessToken;
  } catch (err) {
    console.error("garmin forced refresh failed:", err);
    return null;
  }
}

/** Thrown when there's no usable token: the athlete must connect again. */
export class GarminNotConnectedError extends Error {
  constructor() {
    super("Garmin not connected or refresh token expired");
    this.name = "GarminNotConnectedError";
  }
}

const isUnauthorized = (err: unknown) =>
  !!err && typeof err === "object" && (err as { kind?: string }).kind === "unauthorized";

/**
 * Run Training/partner calls with a valid token. On a 401 the token is
 * refreshed once and `fn` retried once; a second 401 propagates (the athlete
 * has to reconnect). `fn` may run twice, so it must be safe to repeat — the
 * caller re-reads its state rather than assuming the first attempt did nothing.
 */
export async function withGarminToken<T>(uid: string, fn: (token: string) => Promise<T>): Promise<T> {
  const token = await getValidGarminAccessToken(uid);
  if (!token) throw new GarminNotConnectedError();
  try {
    return await fn(token);
  } catch (err) {
    if (!isUnauthorized(err)) throw err;
    const fresh = await forceRefreshGarminToken(uid);
    if (!fresh) throw err;
    return fn(fresh);
  }
}

/** Mirror a 412 locally so the UI stops offering the action until the
 *  permissions webhook (or a reconnect) says otherwise. */
export async function dropGarminPermission(uid: string, permission: string): Promise<void> {
  await tokenDocRef(uid).set(
    {
      permissions: FieldValue.arrayRemove(permission),
      permissionsUpdatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
}

export async function setGarminPermissionsByGarminUser(
  garminUserId: string,
  permissions: string[]
): Promise<void> {
  const uid = await uidForGarminUser(garminUserId);
  if (!uid) return;
  await tokenDocRef(uid).set(
    { permissions, permissionsUpdatedAt: FieldValue.serverTimestamp() },
    { merge: true }
  );
}

/** Forget the connection on our side (both docs). */
export async function removeGarminConnection(uid: string): Promise<void> {
  const conn = await getGarminConnection(uid);
  const batch = getAdminDb().batch();
  batch.delete(tokenDocRef(uid));
  if (conn?.garminUserId) batch.delete(userIndexRef(conn.garminUserId));
  await batch.commit();
  await withdrawGarminConsent(uid);
}

export async function removeGarminConnectionByGarminUser(garminUserId: string): Promise<void> {
  const uid = await uidForGarminUser(garminUserId);
  const batch = getAdminDb().batch();
  if (uid) batch.delete(tokenDocRef(uid));
  batch.delete(userIndexRef(garminUserId));
  await batch.commit();
  if (uid) await withdrawGarminConsent(uid);
}
