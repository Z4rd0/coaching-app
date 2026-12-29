import { deleteGarminRegistration } from "./garmin";
import { getValidGarminAccessToken, removeGarminConnection } from "./garmin-tokens";

/**
 * Garmin requires that an in-app "disconnect" also deletes the user's
 * registration on their side, so data stops flowing — not just our copy.
 */
export async function disconnectGarmin(uid: string): Promise<void> {
  try {
    const token = await getValidGarminAccessToken(uid);
    if (token) await deleteGarminRegistration(token);
  } catch (err) {
    // Still forget our copy: the user asked to disconnect. Garmin will also
    // stop once the tokens expire, and they can revoke from Garmin Connect.
    console.error("garmin deregistration failed:", err);
  }
  await removeGarminConnection(uid);
}
