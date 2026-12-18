import { NextRequest, NextResponse } from "next/server";
import { verifyRequestAuth } from "@/lib/server-auth";
import { GARMIN_AI_CONSENT_OPEN, GARMIN_AI_CONSENT_VERSION } from "@/lib/garmin-consent";
import { getGarminConnection, setGarminAiConsent } from "@/lib/garmin-tokens";

/** POST /api/garmin/ai-consent { accept, version } — the caller's own, separate
 *  choice about Claude reading their Garmin data. Refusing always works. */
export async function POST(req: NextRequest) {
  const caller = await verifyRequestAuth(req);
  if (!caller) {
    return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  if (typeof body?.accept !== "boolean") {
    return NextResponse.json({ error: "Parametri mancanti" }, { status: 400 });
  }
  if (body.accept) {
    if (!GARMIN_AI_CONSENT_OPEN) {
      return NextResponse.json({ error: "Funzione non ancora disponibile." }, { status: 403 });
    }
    if (body.version !== GARMIN_AI_CONSENT_VERSION) {
      return NextResponse.json({ error: "Il testo è cambiato: ricarica la pagina." }, { status: 409 });
    }
    if (!(await getGarminConnection(caller.uid))) {
      return NextResponse.json({ error: "Garmin non è collegato." }, { status: 409 });
    }
  }
  await setGarminAiConsent(caller.uid, body.accept);
  return NextResponse.json({ success: true });
}
