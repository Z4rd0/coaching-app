import { NextRequest, NextResponse } from "next/server";
import { verifyAdmin } from "@/lib/admin-auth";

/** GET /api/admin/me — 200 for admins, 403 for everyone else. */
export async function GET(req: NextRequest) {
  const admin = await verifyAdmin(req);
  return NextResponse.json({ admin: !!admin }, { status: admin ? 200 : 403 });
}
