import { NextRequest, NextResponse } from "next/server";
import {
  exchangeGarminCode,
  fetchGarminPermissions,
  fetchGarminUserId,
  verifyGarminState,
} from "@/lib/garmin";
import { GarminAccountInUseError, saveGarminConnection } from "@/lib/garmin-tokens";
import { getAdminDb } from "@/lib/firebase-admin";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";
  // A coach connects their own Garmin from "Il mio allenamento" on /dashboard.
  let home = "/athlete/dashboard?";
  const back = (result: string) => NextResponse.redirect(`${appUrl}${home}garmin=${result}`);

  // The uid comes from the signed state, never from the query string.
  const uid = state ? verifyGarminState(state) : null;
  if (uid) {
    const isCoach = await getAdminDb()
      .doc(`coaches/${uid}`)
      .get()
      .then((s) => s.exists)
      .catch(() => false);
    if (isCoach) home = "/dashboard?view=personal&";
  }

  // No code = the user declined on Garmin's consent screen.
  if (!code || !state) return back("denied");
  if (!uid) return back("error");

  try {
    const tokens = await exchangeGarminCode(code, state);
    const [garminUserId, permissions] = await Promise.all([
      fetchGarminUserId(tokens.accessToken),
      fetchGarminPermissions(tokens.accessToken),
    ]);
    await saveGarminConnection(uid, {
      ...tokens,
      garminUserId,
      permissions,
      connectedAt: Date.now(),
    });
    return back("connected");
  } catch (err) {
    if (err instanceof GarminAccountInUseError) return back("in_use");
    console.error("garmin callback error:", err);
    return back("error");
  }
}
