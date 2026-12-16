/**
 * Garmin Training API V2 client — workouts and workout schedules.
 * SERVER-ONLY (takes a user access token).
 *
 * Starter limits: 100 requests/min per app, 200/day per user. Every call here
 * counts, so callers skip no-op updates (see workoutFingerprint).
 *
 * Errors become a GarminApiError with a `kind` the route maps to an HTTP
 * status, and a message in Italian the coach can act on.
 */
import { garminApi } from "./garmin";
import type { GarminWorkout } from "./garmin-workout";

export type GarminErrorKind =
  | "unauthorized" // 401: token not valid any more
  | "permission" //   412: athlete revoked WORKOUT_IMPORT
  | "rate_limit" //   429
  | "not_found" //    404: deleted on Garmin's side
  | "bad_request" //  400
  | "forbidden" //    403
  | "server"; //      anything else

export class GarminApiError extends Error {
  constructor(
    readonly kind: GarminErrorKind,
    readonly status: number,
    readonly detail = "",
    /** From Retry-After on a 429, when Garmin sends it. */
    readonly retryAfterSec?: number
  ) {
    super(`Garmin Training API ${status} (${kind})${detail ? `: ${detail}` : ""}`);
    this.name = "GarminApiError";
  }
}

export function errorKindForStatus(status: number): GarminErrorKind {
  switch (status) {
    case 400:
      return "bad_request";
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 412:
      return "permission";
    case 429:
      return "rate_limit";
    default:
      return "server";
  }
}

/** What the coach reads. Pure, so the route and the tests agree. */
export function garminErrorMessage(err: GarminApiError): string {
  switch (err.kind) {
    case "unauthorized":
      return "Il collegamento Garmin dell'atleta non è più valido: l'atleta deve ricollegare Garmin dalla sua dashboard.";
    case "permission":
      return "L'atleta ha revocato a Coaching App il permesso di importare allenamenti in Garmin Connect. Deve riattivarlo da Garmin Connect o ricollegare Garmin.";
    case "rate_limit": {
      const wait = err.retryAfterSec
        ? `tra ${Math.max(1, Math.ceil(err.retryAfterSec / 60))} min`
        : "tra qualche minuto";
      return `Limite di richieste Garmin raggiunto (max 200 al giorno per atleta): riprova ${wait}.`;
    }
    case "not_found":
      return "L'allenamento non esiste più su Garmin Connect.";
    case "bad_request":
      return "Garmin ha rifiutato l'allenamento come non valido.";
    case "forbidden":
      return "Garmin non consente questa operazione.";
    default:
      return "Garmin non risponde correttamente: riprova più tardi.";
  }
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return n;
  const t = Date.parse(value);
  return Number.isNaN(t) ? undefined : Math.max(0, Math.round((t - Date.now()) / 1000));
}

async function call(
  token: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown
): Promise<unknown> {
  const res = await garminApi(token, path, {
    method,
    ...(body !== undefined
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 500);
    throw new GarminApiError(
      errorKindForStatus(res.status),
      res.status,
      detail,
      res.status === 429 ? parseRetryAfter(res.headers.get("retry-after")) : undefined
    );
  }
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Ids can come back as a bare number, a numeric string or inside an object. */
export function readId(data: unknown, key: string): number | null {
  const v = data && typeof data === "object" ? (data as Record<string, unknown>)[key] : data;
  const n = typeof v === "string" && v.trim() !== "" ? Number(v.trim()) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

export interface CreatedWorkout {
  workoutId: number;
  ownerId: number | null;
}

export async function createGarminWorkout(
  token: string,
  workout: GarminWorkout
): Promise<CreatedWorkout> {
  const data = await call(token, "POST", "/workoutportal/workout/v2", workout);
  const workoutId = readId(data, "workoutId");
  if (workoutId == null) {
    throw new GarminApiError("server", 200, "create workout: missing workoutId");
  }
  return { workoutId, ownerId: readId(data, "ownerId") };
}

/** Full replace. Garmin requires ownerId (and the id) on updates. */
export async function updateGarminWorkout(
  token: string,
  workoutId: number,
  workout: GarminWorkout
): Promise<void> {
  await call(token, "PUT", `/training-api/workout/v2/${workoutId}`, { ...workout, workoutId });
}

/** Already gone counts as deleted. */
export async function deleteGarminWorkout(token: string, workoutId: number): Promise<void> {
  try {
    await call(token, "DELETE", `/training-api/workout/v2/${workoutId}`);
  } catch (err) {
    if (!(err instanceof GarminApiError && err.kind === "not_found")) throw err;
  }
}

export async function createGarminSchedule(
  token: string,
  workoutId: number,
  date: string
): Promise<number> {
  const data = await call(token, "POST", "/training-api/schedule/", { workoutId, date });
  const scheduleId = readId(data, "scheduleId");
  if (scheduleId == null) {
    throw new GarminApiError("server", 200, "create schedule: missing scheduleId");
  }
  return scheduleId;
}

export async function updateGarminSchedule(
  token: string,
  scheduleId: number,
  workoutId: number,
  date: string
): Promise<void> {
  await call(token, "PUT", `/training-api/schedule/${scheduleId}`, { scheduleId, workoutId, date });
}

export async function deleteGarminSchedule(token: string, scheduleId: number): Promise<void> {
  try {
    await call(token, "DELETE", `/training-api/schedule/${scheduleId}`);
  } catch (err) {
    if (!(err instanceof GarminApiError && err.kind === "not_found")) throw err;
  }
}
