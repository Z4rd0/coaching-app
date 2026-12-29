/**
 * User management for the /admin page. SERVER-ONLY (Admin SDK): callers must
 * have passed verifyAdmin.
 */
import { FieldPath, FieldValue } from "firebase-admin/firestore";
import { getAdminAuth, getAdminDb } from "./firebase-admin";
import { isAdminUid } from "./admin-auth";
import { adminDeleteAthlete } from "./firestore-admin";
import { disconnectGarmin } from "./garmin-disconnect";
import { getGarminConnection } from "./garmin-tokens";
import { isConsentActive, type GarminConsent } from "./garmin-consent";

export interface AdminUser {
  uid: string;
  email: string;
  name: string;
  /** "password", "google.com", … */
  providers: string[];
  createdAt: string | null;
  lastSignInAt: string | null;
  disabled: boolean;
  isAdmin: boolean;
  role: "coach" | "athlete" | "both" | "none";
  coach: { athletes: number; programs: number; groups: number } | null;
  athlete: { coachId: string; athleteId: string; coachName: string; name: string } | null;
  garmin: "connected" | "expired" | "none";
  /** What looks wrong with this account, in words. */
  issues: string[];
}

export interface AdminAthleteProfile {
  coachId: string;
  athleteId: string;
  name: string;
  coachName: string;
  athleteUid: string | null;
  status: string;
}

export class AdminActionError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
    this.name = "AdminActionError";
  }
}

const toIso = (s?: string | null) => (s ? new Date(s).toISOString() : null);

export async function listAdminUsers(): Promise<{ users: AdminUser[]; profiles: AdminAthleteProfile[] }> {
  const db = getAdminDb();
  const authUsers = [];
  let pageToken: string | undefined;
  do {
    const page = await getAdminAuth().listUsers(1000, pageToken);
    authUsers.push(...page.users);
    pageToken = page.pageToken;
  } while (pageToken);

  const [coaches, access, athletes, tokens, consents] = await Promise.all([
    db.collection("coaches").get(),
    db.collection("athleteAccess").get(),
    db.collectionGroup("athletes").get(),
    // Never the tokens themselves.
    db.collection("athleteGarminTokens").select("refreshExpiresAt").get(),
    db.collection("garminConsents").get(),
  ]);
  const byId = (s: FirebaseFirestore.QuerySnapshot) => new Map(s.docs.map((d) => [d.id, d.data()]));
  const coachById = byId(coaches);
  const accessById = byId(access);
  const tokenById = byId(tokens);
  const consentById = byId(consents);

  const profiles: AdminAthleteProfile[] = athletes.docs.map((d) => {
    const coachId = d.ref.parent.parent!.id;
    const a = d.data();
    return {
      coachId,
      athleteId: d.id,
      name: a.name ?? "",
      coachName: coachById.get(coachId)?.name ?? "",
      athleteUid: a.athleteUid ?? null,
      status: a.status ?? "",
    };
  });
  const profileByKey = new Map(profiles.map((p) => [`${p.coachId}/${p.athleteId}`, p]));

  const coachCounts = new Map(
    await Promise.all(
      coaches.docs.map(async (c) => {
        const [programs, groups] = await Promise.all([
          c.ref.collection("programs").count().get(),
          c.ref.collection("groups").count().get(),
        ]);
        return [
          c.id,
          {
            athletes: profiles.filter((p) => p.coachId === c.id).length,
            programs: programs.data().count,
            groups: groups.data().count,
          },
        ] as const;
      })
    )
  );

  const users = authUsers.map((u): AdminUser => {
    const coach = coachCounts.get(u.uid) ?? null;
    const a = accessById.get(u.uid);
    const profile = a ? profileByKey.get(`${a.coachId}/${a.athleteId}`) : undefined;
    const token = tokenById.get(u.uid);
    const garmin = !token ? "none" : Date.now() >= token.refreshExpiresAt ? "expired" : "connected";

    const issues: string[] = [];
    if (coach && a) issues.push("È sia coach sia atleta: l'app lo tratta come coach.");
    if (!coach && !a) issues.push("Nessun ruolo: non è collegato a un profilo atleta né è un coach.");
    if (coach && !a && !isAdminUid(u.uid) && coach.athletes + coach.programs + coach.groups === 0) {
      issues.push("Coach senza atleti né programmi: potrebbe essere un atleta entrato con l'account sbagliato.");
    }
    if (a && !profile) issues.push("Il profilo atleta collegato non esiste più.");
    else if (a && profile?.athleteUid !== u.uid) issues.push("Il profilo atleta risulta di un altro account.");
    if (garmin === "none" && isConsentActive(consentById.get(u.uid) as GarminConsent | undefined)) {
      issues.push("Ha accettato il consenso Garmin ma il collegamento non risulta attivo.");
    }
    if (garmin === "expired") issues.push("Collegamento Garmin scaduto.");

    return {
      uid: u.uid,
      email: u.email ?? "",
      name: coachById.get(u.uid)?.name ?? profile?.name ?? a?.name ?? u.displayName ?? "",
      providers: u.providerData.map((p) => p.providerId),
      createdAt: toIso(u.metadata.creationTime),
      lastSignInAt: toIso(u.metadata.lastSignInTime),
      disabled: u.disabled,
      isAdmin: isAdminUid(u.uid),
      role: coach && a ? "both" : coach ? "coach" : a ? "athlete" : "none",
      coach,
      athlete: a
        ? {
            coachId: a.coachId,
            athleteId: a.athleteId,
            coachName: coachById.get(a.coachId)?.name ?? "",
            name: profile?.name ?? a.name ?? "",
          }
        : null,
      garmin,
      issues,
    };
  });
  users.sort((x, y) => (y.createdAt ?? "").localeCompare(x.createdAt ?? ""));
  return { users, profiles };
}

// ─── Actions ──────────────────────────────────────────────────────────────────

/** Throws unless the coach account has nothing of value besides its owner's
 *  own logs. */
async function assertEmptyCoach(uid: string): Promise<void> {
  const ref = getAdminDb().doc(`coaches/${uid}`);
  const found = await Promise.all(
    ["athletes", "programs", "groups"].map((c) => ref.collection(c).limit(1).get())
  );
  if (found.some((s) => !s.empty)) {
    throw new AdminActionError("Questo coach ha atleti, programmi o gruppi: il ruolo non si può togliere da qui.");
  }
}

/** Take the coach role off an account that never used it. */
export async function removeCoachRole(uid: string): Promise<void> {
  if (isAdminUid(uid)) throw new AdminActionError("Un admin non può perdere il ruolo coach da qui.");
  const db = getAdminDb();
  const ref = db.doc(`coaches/${uid}`);
  if (!(await ref.get()).exists) throw new AdminActionError("Questo utente non è un coach.");
  await assertEmptyCoach(uid);
  const logs = await db.collection(`coaches/${uid}/athletes/${uid}/logs`).limit(1).get();
  if (!logs.empty) {
    throw new AdminActionError("Ha allenamenti registrati: collegalo a un profilo atleta, così vengono spostati lì.");
  }
  await db.recursiveDelete(ref);
}

/**
 * Make `uid` the account of an athlete profile, replacing the one it had.
 * If the account had become a coach by mistake, that role goes away and the
 * sessions it recorded move to the profile. Garmin stays with `uid`; the
 * replaced account loses its access and its Garmin link, not its login.
 */
export async function linkAccountToAthlete(
  uid: string,
  coachId: string,
  athleteId: string
): Promise<{ movedLogs: number; replacedUid: string | null }> {
  if (uid === coachId || isAdminUid(uid)) {
    throw new AdminActionError("Questo account è un coach attivo: non può diventare atleta.");
  }
  const db = getAdminDb();
  const user = await getAdminAuth().getUser(uid).catch(() => null);
  if (!user) throw new AdminActionError("Utente non trovato.", 404);

  const athleteRef = db.doc(`coaches/${coachId}/athletes/${athleteId}`);
  const [athleteSnap, accessSnap, coachSnap] = await Promise.all([
    athleteRef.get(),
    db.doc(`athleteAccess/${uid}`).get(),
    db.doc(`coaches/${uid}`).get(),
  ]);
  if (!athleteSnap.exists) throw new AdminActionError("Profilo atleta non trovato.", 404);
  const access = accessSnap.data();
  if (access && (access.coachId !== coachId || access.athleteId !== athleteId)) {
    // Its own profile may hold logs and programs: don't orphan them.
    const other = await db.doc(`coaches/${access.coachId}/athletes/${access.athleteId}`).get();
    if (other.exists) throw new AdminActionError("Questo account è già collegato a un altro profilo atleta.");
  }
  if (coachSnap.exists) await assertEmptyCoach(uid);

  const profile = athleteSnap.data()!;
  const replacedUid: string | null =
    profile.athleteUid && profile.athleteUid !== uid ? profile.athleteUid : null;

  // 1. Copy the sessions first: until the switch below nothing is lost, and
  //    running the action again picks up where it stopped.
  const ownLogs = db.collection(`coaches/${uid}/athletes/${uid}/logs`);
  const logs = (await ownLogs.get()).docs;
  for (let i = 0; i < logs.length; i += 400) {
    const copy = db.batch();
    for (const l of logs.slice(i, i + 400)) {
      copy.set(athleteRef.collection("logs").doc(l.id), { ...l.data(), writtenBy: "athlete" });
    }
    await copy.commit();
  }

  // 2. Switch the account, all or nothing.
  const groups = await db.collection(`coaches/${coachId}/groups`).where("memberIds", "array-contains", athleteId).get();
  const batch = db.batch();
  batch.update(athleteRef, { athleteUid: uid, status: "active" });
  batch.set(db.doc(`athleteAccess/${uid}`), {
    coachId,
    athleteId,
    name: profile.name ?? user.displayName ?? "Atleta",
    email: user.email ?? "",
  });
  if (replacedUid) {
    const old = (await db.doc(`athleteAccess/${replacedUid}`).get()).data();
    if (old?.coachId === coachId && old?.athleteId === athleteId) {
      batch.delete(db.doc(`athleteAccess/${replacedUid}`));
    }
  }
  for (const g of groups.docs) {
    const members: string[] = g.data().memberUids ?? [];
    batch.update(g.ref, {
      memberUids: Array.from(new Set([...members.filter((m) => m !== replacedUid), uid])),
    });
    const stats = replacedUid ? g.data().stats?.[replacedUid] : undefined;
    if (replacedUid && stats) {
      batch.update(
        g.ref,
        new FieldPath("stats", uid), stats,
        new FieldPath("stats", replacedUid), FieldValue.delete()
      );
    }
  }
  if (coachSnap.exists) batch.delete(db.doc(`coaches/${uid}`));
  await batch.commit();

  // 3. Leftovers: the mistaken coach space, and a Garmin link that would keep
  //    the same watch from being connected to the new account.
  if (coachSnap.exists || logs.length) await db.recursiveDelete(db.doc(`coaches/${uid}`));
  if (replacedUid) await disconnectGarmin(replacedUid);
  return { movedLogs: logs.length, replacedUid };
}

/**
 * Erase an account for good: training data, connected services, login.
 * A coach with athletes, programs or groups is refused: other people's data
 * hangs from it. The login goes last, so a failure half way can be retried.
 * The Garmin consent record stays (withdrawn): it proves what was accepted.
 */
export async function deleteUser(uid: string, confirm: string): Promise<void> {
  if (isAdminUid(uid)) throw new AdminActionError("Un admin non può essere eliminato da qui.");
  const user = await getAdminAuth().getUser(uid).catch(() => null);
  if (!user) throw new AdminActionError("Utente non trovato.", 404);
  if (confirm.trim().toLowerCase() !== (user.email ?? uid).toLowerCase()) {
    throw new AdminActionError("L'email di conferma non corrisponde.", 400);
  }
  const db = getAdminDb();
  await assertEmptyCoach(uid);

  const garminUserId = (await getGarminConnection(uid))?.garminUserId;
  await disconnectGarmin(uid);
  if (garminUserId) {
    const pushes = await db.collection("garminActivities").where("garminUserId", "==", garminUserId).get();
    await Promise.all(pushes.docs.map((d) => d.ref.delete()));
  }

  const access = (await db.doc(`athleteAccess/${uid}`).get()).data();
  if (access) {
    const { coachId, athleteId } = access as { coachId: string; athleteId: string };
    const profile = (await db.doc(`coaches/${coachId}/athletes/${athleteId}`).get()).data();
    // A profile since handed to another account is not this user's to erase.
    if (profile?.athleteUid === uid) {
      const groups = await db.collection(`coaches/${coachId}/groups`).get();
      for (const g of groups.docs) {
        const feed = await g.ref.collection("feed").where("athleteUid", "==", uid).get();
        await Promise.all(feed.docs.map((d) => d.ref.delete()));
      }
      const invites = await db.collection(`coaches/${coachId}/invites`).where("athleteId", "==", athleteId).get();
      await Promise.all(invites.docs.map((d) => d.ref.delete()));
      await adminDeleteAthlete(coachId, athleteId);
    }
  }
  await Promise.all(
    [`athleteAccess/${uid}`, `athleteStravaTokens/${uid}`, `athleteTredictTokens/${uid}`, `importUsage/${uid}`].map((p) =>
      db.doc(p).delete()
    )
  );
  await db.recursiveDelete(db.doc(`coaches/${uid}`));
  await getAdminAuth().deleteUser(uid);
}

/** Block or restore the login. Open sessions last until their token expires
 *  (one hour at most). */
export async function setUserDisabled(uid: string, disabled: boolean): Promise<void> {
  if (isAdminUid(uid)) throw new AdminActionError("Un admin non può essere bloccato da qui.");
  await getAdminAuth().updateUser(uid, { disabled });
  if (disabled) await getAdminAuth().revokeRefreshTokens(uid);
}
