import { NextRequest, NextResponse } from "next/server";
import { isGarminWebhookForUs } from "@/lib/garmin";
import { setGarminPermissionsByGarminUser } from "@/lib/garmin-tokens";

/**
 * POST /api/garmin/webhook/permissions
 * The athlete changed what they share (e.g. turned off WORKOUT_IMPORT).
 * Body: { userPermissionsChange: [{ userId, permissions: [...] }] }.
 */
export async function POST(req: NextRequest) {
  if (!isGarminWebhookForUs(req.headers)) {
    return NextResponse.json({ error: "Unknown client" }, { status: 403 });
  }
  try {
    const body = (await req.json()) as {
      userPermissionsChange?: { userId?: string; permissions?: unknown }[];
    };
    for (const c of body.userPermissionsChange ?? []) {
      if (!c.userId) continue;
      const perms = Array.isArray(c.permissions)
        ? c.permissions.filter((p): p is string => typeof p === "string")
        : [];
      await setGarminPermissionsByGarminUser(c.userId, perms);
    }
  } catch (err) {
    console.error("garmin permissions webhook error:", err);
  }
  return new NextResponse(null, { status: 200 });
}
