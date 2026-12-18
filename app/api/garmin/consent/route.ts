import { NextRequest, NextResponse } from "next/server";
import { verifyRequestAuth } from "@/lib/server-auth";
import { GARMIN_CONSENT_VERSION } from "@/lib/garmin-consent";
import { saveGarminConsent } from "@/lib/garmin-tokens";

/** POST /api/garmin/consent { version } — records what the caller accepted.
 *  Withdrawn by disconnecting Garmin. */
export async function POST(req: NextRequest) {
  const caller = await verifyRequestAuth(req);
  if (!caller) {
    return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  // A page left open since before the text changed showed something else.
  if (body?.version !== GARMIN_CONSENT_VERSION) {
    return NextResponse.json({ error: "Il testo è cambiato: ricarica la pagina." }, { status: 409 });
  }
  await saveGarminConsent(caller.uid);
  return NextResponse.json({ success: true });
}
