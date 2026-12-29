import type { NextRequest } from "next/server";
import { verifyRequestAuth, type AuthedUser } from "./server-auth";

/** Admins are listed in the ADMIN_UIDS env var. Not a Firestore field: a coach
 *  can write their own coach doc, so anything there could be self-granted. */
export function isAdminUid(uid: string): boolean {
  return (process.env.ADMIN_UIDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(uid);
}

/** The caller if they are an admin, otherwise null. */
export async function verifyAdmin(req: NextRequest): Promise<AuthedUser | null> {
  const caller = await verifyRequestAuth(req);
  return caller && isAdminUid(caller.uid) ? caller : null;
}
