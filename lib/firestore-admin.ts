/**
 * Firestore helpers for server-side API routes (Firebase Admin SDK).
 * Mirror of lib/firestore.ts but runs with admin privileges.
 */
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getAdminDb } from "./firebase-admin";
import type { Coach, Athlete, AthleteAccess, Invite, WorkoutLog } from "@/types";

const db = () => getAdminDb();

const logsCollection = (coachId: string, athleteId: string) =>
  db().collection("coaches").doc(coachId).collection("athletes").doc(athleteId).collection("logs");

export async function adminGetLogs(
  coachId: string,
  athleteId: string,
  limitCount = 50
): Promise<WorkoutLog[]> {
  const snap = await logsCollection(coachId, athleteId)
    .orderBy("date", "desc")
    .limit(limitCount)
    .get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as unknown as WorkoutLog));
}

// ─── Paths ────────────────────────────────────────────────────────────────────

const coachDoc = (coachId: string) => db().collection("coaches").doc(coachId);
const athleteDoc = (coachId: string, athleteId: string) =>
  coachDoc(coachId).collection("athletes").doc(athleteId);
const inviteDoc = (coachId: string, inviteId: string) =>
  coachDoc(coachId).collection("invites").doc(inviteId);
const athleteAccessDoc = (athleteUid: string) =>
  db().collection("athleteAccess").doc(athleteUid);

// ─── Coach ────────────────────────────────────────────────────────────────────

export async function adminGetCoach(coachId: string): Promise<Coach | null> {
  const snap = await coachDoc(coachId).get();
  if (!snap.exists) return null;
  return { id: snap.id, ...snap.data() } as Coach;
}

// ─── Athletes ─────────────────────────────────────────────────────────────────

export async function adminCreateAthlete(
  coachId: string,
  data: Omit<Athlete, "id" | "createdAt">
): Promise<string> {
  const ref = await coachDoc(coachId).collection("athletes").add({
    ...data,
    createdAt: FieldValue.serverTimestamp(),
  });
  return ref.id;
}

export async function adminGetAthlete(
  coachId: string,
  athleteId: string
): Promise<Athlete | null> {
  const snap = await athleteDoc(coachId, athleteId).get();
  if (!snap.exists) return null;
  return { id: snap.id, ...snap.data() } as Athlete;
}

export async function adminActivateAthlete(
  coachId: string,
  athleteId: string,
  athleteUid: string,
  name: string,
  email: string
): Promise<void> {
  await athleteDoc(coachId, athleteId).update({
    athleteUid,
    status: "active",
  });
  const access: AthleteAccess = { coachId, athleteId, name, email };
  await athleteAccessDoc(athleteUid).set(access);
}

/**
 * Delete an athlete profile. Firestore doesn't cascade deletes, so: out of
 * every group, then the access doc, then the profile with logs and programs.
 */
export async function adminDeleteAthlete(coachId: string, athleteId: string): Promise<void> {
  const athleteRef = athleteDoc(coachId, athleteId);
  const athleteUid: string | undefined = (await athleteRef.get()).data()?.athleteUid;

  // 1. Remove from groups (membership + leaderboard stats)
  const groupsSnap = await db()
    .collection(`coaches/${coachId}/groups`)
    .where("memberIds", "array-contains", athleteId)
    .get();
  await Promise.all(
    groupsSnap.docs.map((g) =>
      g.ref.update({
        memberIds: FieldValue.arrayRemove(athleteId),
        ...(athleteUid
          ? {
              memberUids: FieldValue.arrayRemove(athleteUid),
              [`stats.${athleteUid}`]: FieldValue.delete(),
            }
          : {}),
      })
    )
  );

  // 2. Drop the access doc (only if it still points to this coach/athlete)
  if (athleteUid) {
    const accessRef = db().doc(`athleteAccess/${athleteUid}`);
    const accessSnap = await accessRef.get();
    if (
      accessSnap.exists &&
      accessSnap.data()?.coachId === coachId &&
      accessSnap.data()?.athleteId === athleteId
    ) {
      await accessRef.delete();
    }
  }

  // 3. Recursive delete: athlete doc + logs + programs subcollections
  await db().recursiveDelete(athleteRef);
}

// ─── Groups ───────────────────────────────────────────────────────────────────

/**
 * Add the athlete's auth UID to every group they were pre-added to while
 * still pending — memberUids is what security rules check for member access.
 */
export async function adminSyncGroupMembership(
  coachId: string,
  athleteId: string,
  athleteUid: string
): Promise<void> {
  const snap = await coachDoc(coachId)
    .collection("groups")
    .where("memberIds", "array-contains", athleteId)
    .get();
  await Promise.all(
    snap.docs.map((d) =>
      d.ref.update({ memberUids: FieldValue.arrayUnion(athleteUid) })
    )
  );
}

// ─── Invites ──────────────────────────────────────────────────────────────────

export async function adminCreateInvite(
  coachId: string,
  data: Omit<Invite, "id" | "createdAt" | "expiresAt">
): Promise<string> {
  const expiresAt = Timestamp.fromDate(
    new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
  );
  const ref = await coachDoc(coachId).collection("invites").add({
    ...data,
    status: "pending",
    createdAt: FieldValue.serverTimestamp(),
    expiresAt,
  });
  return ref.id;
}

export async function adminGetInvite(
  coachId: string,
  inviteId: string
): Promise<(Invite & { _ref: FirebaseFirestore.DocumentReference }) | null> {
  const snap = await inviteDoc(coachId, inviteId).get();
  if (!snap.exists) return null;
  return { id: snap.id, ...snap.data(), _ref: snap.ref } as Invite & {
    _ref: FirebaseFirestore.DocumentReference;
  };
}

export async function adminUpdateInviteStatus(
  coachId: string,
  inviteId: string,
  status: Invite["status"]
): Promise<void> {
  await inviteDoc(coachId, inviteId).update({ status });
}
