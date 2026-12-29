import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAdmin } from "@/lib/admin-auth";
import {
  AdminActionError,
  deleteUser,
  linkAccountToAthlete,
  listAdminUsers,
  removeCoachRole,
  setUserDisabled,
} from "@/lib/admin-users";
import { disconnectGarmin } from "@/lib/garmin-disconnect";

export const dynamic = "force-dynamic";

// Ids end up in document paths: a slash would point somewhere else.
const id = z.string().min(1).max(128).regex(/^[^/]+$/);
const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("link-athlete"), uid: id, coachId: id, athleteId: id }),
  z.object({ action: z.literal("remove-coach"), uid: id }),
  z.object({ action: z.literal("disconnect-garmin"), uid: id }),
  z.object({ action: z.literal("delete"), uid: id, confirm: z.string().max(320) }),
  z.object({ action: z.literal("set-disabled"), uid: id, disabled: z.boolean() }),
]);

/** GET /api/admin/users — every account, with role, Garmin state and anomalies. */
export async function GET(req: NextRequest) {
  if (!(await verifyAdmin(req))) return NextResponse.json({ error: "Non autorizzato" }, { status: 403 });
  try {
    return NextResponse.json(await listAdminUsers());
  } catch (err) {
    console.error("admin users error:", err);
    return NextResponse.json({ error: "Errore interno" }, { status: 500 });
  }
}

/** POST /api/admin/users — one of the actions above. */
export async function POST(req: NextRequest) {
  const admin = await verifyAdmin(req);
  if (!admin) return NextResponse.json({ error: "Non autorizzato" }, { status: 403 });
  const parsed = Action.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Parametri non validi" }, { status: 400 });
  const a = parsed.data;
  try {
    let message = "Fatto.";
    if (a.action === "link-athlete") {
      const r = await linkAccountToAthlete(a.uid, a.coachId, a.athleteId);
      message = `Account collegato. Allenamenti spostati: ${r.movedLogs}.`;
    } else if (a.action === "remove-coach") await removeCoachRole(a.uid);
    else if (a.action === "disconnect-garmin") await disconnectGarmin(a.uid);
    else if (a.action === "delete") {
      await deleteUser(a.uid, a.confirm);
      message = "Utente eliminato.";
    } else await setUserDisabled(a.uid, a.disabled);
    console.log("admin action:", a.action, "by", admin.uid, "on", a.uid);
    return NextResponse.json({ success: true, message });
  } catch (err) {
    if (err instanceof AdminActionError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("admin action error:", a.action, err);
    return NextResponse.json({ error: "Errore interno" }, { status: 500 });
  }
}
