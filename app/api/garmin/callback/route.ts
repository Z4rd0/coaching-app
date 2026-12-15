import { NextRequest, NextResponse } from "next/server";
import {
  exchangeGarminCode,
  fetchGarminPermissions,
  fetchGarminUserId,
  verifyGarminState,
} from "@/lib/garmin";
import { saveGarminConnection } from "@/lib/garmin-tokens";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";
  const back = (result: string) =>
    NextResponse.redirect(`${appUrl}/athlete/dashboard?garmin=${result}`);

  // No code = the athlete declined on Garmin's consent screen.
  if (!code || !state) return back("denied");

  // The uid comes from the signed state, never from the query string.
  const uid = verifyGarminState(state);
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
    console.error("garmin callback error:", err);
    return back("error");
  }
}
