import { beforeEach, describe, expect, it, vi } from "vitest";

let docs: Record<string, Record<string, unknown>> = {};
vi.mock("@/lib/firebase-admin", () => ({
  getAdminAuth: () => ({}),
  getAdminDb: () => ({
    doc: (path: string) => ({ get: async () => ({ exists: path in docs, data: () => docs[path] }) }),
  }),
}));

const calls: string[] = [];
const push = vi.fn();
const cleanup = vi.fn();
vi.mock("@/lib/garmin-sync", async (orig) => ({
  ...(await orig<typeof import("@/lib/garmin-sync")>()),
  pushUpcomingToGarmin: (...a: unknown[]) => (calls.push("push"), push(...a)),
  cleanupRemovedSessions: (...a: unknown[]) => (calls.push("cleanup"), cleanup(...a)),
}));

const { POST } = await import("@/app/api/internal/garmin/sync-program/route");

const call = async (body: unknown, authorization: string | null = "Bearer test-secret") => {
  const res = await POST(
    new Request("http://localhost/api/internal/garmin/sync-program", {
      method: "POST",
      headers: authorization ? { authorization } : {},
      body: JSON.stringify(body),
    }) as never
  );
  return { status: res.status, body: await res.json() };
};

const ok = { coachId: "coach", athleteId: "ath", programId: "p1" };

beforeEach(() => {
  vi.stubEnv("MCP_SHARED_SECRET", "test-secret");
  calls.length = 0;
  push.mockReset().mockResolvedValue({ sent: [], failed: [] });
  cleanup.mockReset().mockResolvedValue({ removed: ["s9"], failed: [] });
  docs = {
    "coaches/coach": {},
    "coaches/other": {},
    "coaches/coach/athletes/ath": { athleteUid: "ath-uid" },
    "coaches/coach/athletes/invited": {},
  };
});

describe("sync-program: who may call it", () => {
  it("is off without a configured secret, even for an empty bearer", async () => {
    vi.stubEnv("MCP_SHARED_SECRET", "");
    expect((await call(ok, "Bearer ")).status).toBe(503);
  });

  it("refuses a missing or wrong secret before touching Garmin", async () => {
    for (const h of [null, "Bearer wrong", "test-secret", "Bearer test-secret2"]) {
      expect((await call(ok, h)).status).toBe(401);
    }
    expect(calls).toEqual([]);
  });

  it("refuses an athlete of another coach, an unknown coach and an athlete posing as coach", async () => {
    docs["athleteAccess/ath-uid"] = { coachId: "coach", athleteId: "ath" };
    for (const coachId of ["other", "nobody", "ath-uid"]) {
      expect((await call({ ...ok, coachId })).status).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  it("refuses ids that would change the document path", async () => {
    expect((await call({ ...ok, programId: "a/b" })).status).toBe(400);
    expect((await call({ ...ok, athleteId: "a/b" })).status).toBe(400);
    expect((await call(null)).status).toBe(400);
  });
});

describe("sync-program: what it does", () => {
  it("sends for the athlete resolved on the server", async () => {
    await call({ ...ok, athleteUid: "someone-else" });
    expect(push.mock.calls[0][0]).toEqual({ coachId: "coach", athleteId: "ath", athleteUid: "ath-uid" });
    expect(calls).toEqual(["push"]);
  });

  it("uses the library program for the coach's own training", async () => {
    await call({ ...ok, athleteId: "coach" });
    expect(push.mock.calls[0][0]).toMatchObject({ athleteUid: "coach", self: true });
  });

  it("skips an athlete who has no account yet", async () => {
    const r = await call({ ...ok, athleteId: "invited" });
    expect(r).toEqual({ status: 200, body: { skipped: "not_connected", sent: [], failed: [] } });
  });

  it("cleans up before sending, and sends even if the cleanup fails", async () => {
    expect((await call({ ...ok, cleanup: true })).body.cleanup).toEqual({ removed: ["s9"], failed: [] });
    expect(calls).toEqual(["cleanup", "push"]);
    cleanup.mockRejectedValue(new Error("firestore"));
    const r = await call({ ...ok, cleanup: true });
    expect(r.status).toBe(200);
    expect(r.body.cleanup.error).toBeTruthy();
    expect(push).toHaveBeenCalledTimes(2);
  });
});
