import { NextRequest, NextResponse } from "next/server";
import { adminDeleteAthlete } from "@/lib/firestore-admin";
import { getAdminDb } from "@/lib/firebase-admin";
import { verifyRequestAuth } from "@/lib/server-auth";

/**
 * POST /api/delete-athlete — Body: { athleteId }
 * Coach-only (coachId = token uid). See adminDeleteAthlete.
 */
export async function POST(req: NextRequest) {
  try {
    const { athleteId } = await req.json();
    if (!athleteId) {
      return NextResponse.json({ error: "Parametri mancanti" }, { status: 400 });
    }

    const caller = await verifyRequestAuth(req);
    if (!caller) {
      return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
    }
    const coachId = caller.uid;

    const db = getAdminDb();
    const athleteRef = db.doc(`coaches/${coachId}/athletes/${athleteId}`);
    const athleteSnap = await athleteRef.get();
    if (!athleteSnap.exists) {
      return NextResponse.json({ error: "Atleta non trovato" }, { status: 404 });
    }
    await adminDeleteAthlete(coachId, athleteId);

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("delete-athlete error:", err);
    return NextResponse.json({ error: "Errore interno" }, { status: 500 });
  }
}
