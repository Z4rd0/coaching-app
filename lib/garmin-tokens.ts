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
 */
import { FieldValue } from "firebase-admin/firestore";
import { getAdminDb } from "./firebase-admin";
import { refreshGarminToken, type GarminTokens } from "./garmin";

export interface StoredGarminConnection extends GarminTokens {
  garminUserId: string;
  /** As granted by the athlete, e.g. ["ACTIVITY_EXPORT", "WORKOUT_IMPORT"]. */
  permissions: string[];
  connectedAt: number;
}

const tokenDocRef = (uid: string) => getAdminDb().collection("athleteGarminTokens").doc(uid);
const userIndexRef = (garminUserId: string) =>
  getAdminDb().collection("garminUsers").doc(garminUserId);

export async function saveGarminConnection(
  uid: string,
  conn: StoredGarminConnection
): Promise<void> {
  const db = getAdminDb();
  const index = await userIndexRef(conn.garminUserId).get();
  const previousUid = index.exists ? (index.data()?.uid as string | undefined) : undefined;

  const batch = db.batch();
  // The same Garmin account can only feed one app user: if it was linked to a
  // different account before, that link is dropped.
  if (previousUid && previousUid !== uid) batch.delete(tokenDocRef(previousUid));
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
}

export async function removeGarminConnectionByGarminUser(garminUserId: string): Promise<void> {
  const uid = await uidForGarminUser(garminUserId);
  const batch = getAdminDb().batch();
  if (uid) batch.delete(tokenDocRef(uid));
  batch.delete(userIndexRef(garminUserId));
  await batch.commit();
}
