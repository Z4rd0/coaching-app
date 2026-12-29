import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import { adminActivateAthlete, adminSyncGroupMembership } from "@/lib/firestore-admin";
import { verifyRequestAuth } from "@/lib/server-auth";

/**
 * GET /api/join?coachId=...&athleteId=...
 * Returns coach name + athlete name/email for the join page (no auth required).
 * Uses Admin SDK — safe to expose limited fields only.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const coachId = searchParams.get("coachId");
  const athleteId = searchParams.get("athleteId");

  if (!coachId || !athleteId) {
    return NextResponse.json({ error: "Missing params" }, { status: 400 });
  }

  try {
    const db = getAdminDb();
    const [coachSnap, athleteSnap] = await Promise.all([
      db.doc(`coaches/${coachId}`).get(),
      db.doc(`coaches/${coachId}/athletes/${athleteId}`).get(),
    ]);

    // The athlete doc is the source of truth for the join. The coach doc
    // is only used to display the coach's name — fall back gracefully
    // if it's missing (older accounts may not have one).
    if (!athleteSnap.exists) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const athlete = athleteSnap.data()!;
    const alreadyActive = athlete.status === "active";

    return NextResponse.json({
      coachName: coachSnap.data()?.name ?? "Coach",
      athleteName: athlete.name ?? "",
      athleteEmail: athlete.email ?? "",
      alreadyActive,
    });
  } catch (err) {
    console.error("join/info error:", err);
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: "Server error", message }, { status: 500 });
  }
}

/**
 * POST /api/join — Body: { coachId, athleteId, name? }; uid from the ID token.
 * Links the caller to the invited athlete profile. One account has one role:
 * a coach account or one linked to another profile is refused, as is a profile
 * that already belongs to a different account.
 */
export async function POST(req: NextRequest) {
  try {
    const caller = await verifyRequestAuth(req);
    if (!caller) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });

    const { coachId, athleteId, name } = (await req.json().catch(() => null)) ?? {};
    // Ids end up in document paths: a slash would point somewhere else.
    if (![coachId, athleteId].every((v) => typeof v === "string" && v && !v.includes("/"))) {
      return NextResponse.json({ error: "Parametri mancanti" }, { status: 400 });
    }

    const db = getAdminDb();
    const [athleteSnap, accessSnap, coachSnap] = await Promise.all([
      db.doc(`coaches/${coachId}/athletes/${athleteId}`).get(),
      db.doc(`athleteAccess/${caller.uid}`).get(),
      db.doc(`coaches/${caller.uid}`).get(),
    ]);
    if (!athleteSnap.exists) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
    if (coachSnap.exists) return NextResponse.json({ error: "IS_COACH" }, { status: 409 });

    const access = accessSnap.data();
    if (access && (access.coachId !== coachId || access.athleteId !== athleteId)) {
      return NextResponse.json({ error: "OTHER_COACH" }, { status: 409 });
    }
    const athlete = athleteSnap.data()!;
    const mine = athlete.athleteUid === caller.uid;
    const open = !athlete.athleteUid && (athlete.status === "pending" || athlete.status === "invited");
    if (!mine && !open) return NextResponse.json({ error: "ALREADY_LINKED" }, { status: 409 });

    const displayName =
      (typeof name === "string" && name.trim()) || access?.name || athlete.name || caller.name || "Atleta";
    await adminActivateAthlete(coachId, athleteId, caller.uid, displayName, caller.email ?? "");
    await adminSyncGroupMembership(coachId, athleteId, caller.uid);
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("join error:", err);
    return NextResponse.json({ error: "Errore interno" }, { status: 500 });
  }
}
