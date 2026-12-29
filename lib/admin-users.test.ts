import { beforeEach, describe, expect, it, vi } from "vitest";

// In-memory Firestore: path → data. Only what these flows use.
type Data = Record<string, unknown>;
let docs: Record<string, Data> = {};
const under = (col: string) =>
  Object.keys(docs).filter((p) => p.startsWith(`${col}/`) && !p.slice(col.length + 1).includes("/"));
const setIn = (o: Data, path: string[], v: unknown) => {
  const [k, ...rest] = path;
  if (rest.length) setIn((o[k] ??= {}) as Data, rest, v);
  else if ((v as { constructor?: { name?: string } })?.constructor?.name === "DeleteTransform") delete o[k];
  else o[k] = v;
};
const doc = (path: string) => ({
  path,
  id: path.split("/").pop()!,
  get: async () => ({ exists: path in docs, id: path.split("/").pop()!, data: () => docs[path] }),
  set: async (d: Data) => { docs[path] = d; },
  update: async (d: Data) => {
    for (const [k, v] of Object.entries(d)) {
      const kind = (v as { constructor?: { name?: string } })?.constructor?.name;
      if (kind === "ArrayRemoveTransform" || kind === "ArrayUnionTransform") {
        const list = (docs[path][k] as unknown[]) ?? [];
        const els = (v as { elements: unknown[] }).elements;
        docs[path][k] = kind === "ArrayRemoveTransform"
          ? list.filter((x) => !els.includes(x))
          : Array.from(new Set([...list, ...els]));
      } else setIn(docs[path], k.split("."), v);
    }
  },
  delete: async () => { delete docs[path]; },
  collection: (c: string) => collection(`${path}/${c}`),
});
type Ref = ReturnType<typeof doc>;
const query = (paths: () => string[]) => ({
  get: async () => {
    const ds = paths().map((p) => ({ id: p.split("/").pop()!, ref: doc(p), data: () => docs[p] }));
    return { docs: ds, empty: ds.length === 0 };
  },
});
const collection = (c: string) => ({
  ...query(() => under(c)),
  doc: (id: string) => doc(`${c}/${id}`),
  limit: () => query(() => under(c)),
  where: (f: string, op: string, v: unknown) =>
    query(() => under(c).filter((p) => (op === "==" ? docs[p][f] === v : (docs[p][f] as unknown[])?.includes(v)))),
});
const db = {
  doc,
  collection,
  batch: () => {
    const ops: (() => void)[] = [];
    return {
      set: (r: Ref, d: Data) => ops.push(() => { docs[r.path] = d; }),
      delete: (r: Ref) => ops.push(() => { delete docs[r.path]; }),
      update: (r: Ref, first: unknown, ...rest: unknown[]) =>
        ops.push(() => {
          if (!rest.length) { Object.assign(docs[r.path], first); return; }
          const args = [first, ...rest];
          for (let i = 0; i < args.length; i += 2) {
            setIn(docs[r.path], (args[i] as { segments: string[] }).segments, args[i + 1]);
          }
        }),
      commit: async () => ops.forEach((o) => o()),
    };
  },
  recursiveDelete: async (r: Ref) => {
    for (const p of Object.keys(docs)) if (p === r.path || p.startsWith(`${r.path}/`)) delete docs[p];
  },
};
const authApi = {
  getUser: vi.fn(async (uid: string) => ({ uid, email: `${uid}@x.it` })),
  updateUser: vi.fn(),
  revokeRefreshTokens: vi.fn(),
  deleteUser: vi.fn(),
  // The bearer token is the uid itself.
  verifyIdToken: async (t: string) => ({ uid: t, email: `${t}@x.it` }),
};
vi.mock("@/lib/firebase-admin", () => ({ getAdminDb: () => db, getAdminAuth: () => authApi }));
vi.mock("@/lib/garmin", async (orig) => ({
  ...(await orig<typeof import("@/lib/garmin")>()),
  deleteGarminRegistration: vi.fn(),
}));

const { deleteUser, linkAccountToAthlete, removeCoachRole, setUserDisabled } = await import("@/lib/admin-users");
const { saveGarminConnection, GarminAccountInUseError } = await import("@/lib/garmin-tokens");
const { POST: adminPost, GET: adminGet } = await import("@/app/api/admin/users/route");
const { POST: join } = await import("@/app/api/join/route");

const FUTURE = Date.now() + 1e9;
const conn = (garminUserId: string, refreshExpiresAt = FUTURE) => ({
  garminUserId, accessToken: "a", refreshToken: "r", expiresAt: FUTURE, refreshExpiresAt, permissions: [], connectedAt: 1,
});
const request = (url: string, uid: string | null, body?: unknown) =>
  new Request(`http://localhost${url}`, {
    method: body === undefined ? "GET" : "POST",
    headers: uid ? { authorization: `Bearer ${uid}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as never;

const PROFILE = "coaches/boss/athletes/ath";
beforeEach(() => {
  vi.stubEnv("ADMIN_UIDS", "boss, second");
  authApi.updateUser.mockClear();
  authApi.revokeRefreshTokens.mockClear();
  authApi.deleteUser.mockClear();
  // The real case: joined with a password, then Google made a second, coach account.
  docs = {
    "coaches/boss": { name: "Boss" },
    "coaches/boss/programs/p": {},
    [PROFILE]: { name: "Cinzia", athleteUid: "old", status: "active" },
    "coaches/boss/groups/g": { memberIds: ["ath"], memberUids: ["old", "z"], stats: { old: { sessions: 3 } } },
    "athleteAccess/old": { coachId: "boss", athleteId: "ath" },
    "coaches/new": { name: "Cinzia" },
    "coaches/new/athletes/new/logs/garmin_1": { notes: "run", writtenBy: "coach" },
    "athleteGarminTokens/new": conn("G1"),
    "garminUsers/G1": { uid: "new" },
  };
});

describe("linkAccountToAthlete", () => {
  it("turns the mistaken coach into the athlete, with logs, groups and Garmin", async () => {
    expect(await linkAccountToAthlete("new", "boss", "ath")).toEqual({ movedLogs: 1, replacedUid: "old" });
    expect(docs[PROFILE].athleteUid).toBe("new");
    expect(docs["athleteAccess/new"]).toMatchObject({ coachId: "boss", athleteId: "ath", email: "new@x.it" });
    expect(docs["athleteAccess/old"]).toBeUndefined();
    expect(docs[`${PROFILE}/logs/garmin_1`]).toEqual({ notes: "run", writtenBy: "athlete" });
    expect(Object.keys(docs).filter((p) => p.startsWith("coaches/new"))).toEqual([]);
    expect(docs["coaches/boss/groups/g"]).toMatchObject({ memberUids: ["z", "new"], stats: { new: { sessions: 3 } } });
    expect((docs["coaches/boss/groups/g"].stats as Data).old).toBeUndefined();
    expect(docs["athleteGarminTokens/new"]).toBeDefined();
    expect(docs["garminUsers/G1"]).toEqual({ uid: "new" });
  });

  it("refuses real coaches, admins and accounts of another profile, changing nothing", async () => {
    docs["coaches/new/programs/x"] = {};
    docs["coaches/boss/athletes/other"] = {};
    docs["athleteAccess/busy"] = { coachId: "boss", athleteId: "other" };
    const before = structuredClone(docs);
    for (const uid of ["new", "boss", "second", "busy"]) {
      await expect(linkAccountToAthlete(uid, "boss", "ath")).rejects.toThrow();
    }
    expect(docs).toEqual(before);
  });
});

describe("other actions", () => {
  it("removes the coach role only from an empty account", async () => {
    await expect(removeCoachRole("new")).rejects.toThrow(/allenamenti/);
    await expect(removeCoachRole("boss")).rejects.toThrow();
    delete docs["coaches/new/athletes/new/logs/garmin_1"];
    await removeCoachRole("new");
    expect(docs["coaches/new"]).toBeUndefined();
  });

  it("never blocks an admin", async () => {
    await expect(setUserDisabled("second", true)).rejects.toThrow();
    await setUserDisabled("new", true);
    expect(authApi.updateUser).toHaveBeenCalledWith("new", { disabled: true });
    expect(authApi.revokeRefreshTokens).toHaveBeenCalledWith("new");
  });
});

describe("deleteUser", () => {
  it("erases an athlete everywhere, and only them", async () => {
    Object.assign(docs, {
      [`${PROFILE}/logs/l1`]: {},
      [`${PROFILE}/programs/p1`]: {},
      "coaches/boss/athletes/z": { athleteUid: "z" },
      "coaches/boss/groups/g/feed/l1": { athleteUid: "old" },
      "coaches/boss/groups/g/feed/l2": { athleteUid: "z" },
      "coaches/boss/invites/i": { athleteId: "ath" },
      "athleteStravaTokens/old": {},
      "athleteGarminTokens/old": conn("G2"),
      "garminUsers/G2": { uid: "old" },
      "garminActivities/a": { garminUserId: "G2" },
      "garminActivities/b": { garminUserId: "G1" },
    });
    await deleteUser("old", " Old@x.it ");
    expect(Object.keys(docs).sort()).toEqual([
      "athleteGarminTokens/new", "coaches/boss", "coaches/boss/athletes/z", "coaches/boss/groups/g",
      "coaches/boss/groups/g/feed/l2", "coaches/boss/programs/p", "coaches/new",
      "coaches/new/athletes/new/logs/garmin_1", "garminActivities/b", "garminUsers/G1",
    ]);
    expect(docs["coaches/boss/groups/g"]).toEqual({ memberIds: [], memberUids: ["z"], stats: {} });
    expect(authApi.deleteUser).toHaveBeenCalledWith("old");
  });

  it("leaves a profile that now belongs to another account", async () => {
    docs[PROFILE].athleteUid = "new";
    await deleteUser("old", "old@x.it");
    expect(docs[PROFILE]).toBeDefined();
    expect(docs["athleteAccess/old"]).toBeUndefined();
  });

  it("refuses admins, coaches with data and a wrong confirmation, changing nothing", async () => {
    docs["coaches/real"] = {};
    docs["coaches/real/athletes/x"] = {};
    const before = structuredClone(docs);
    await expect(deleteUser("boss", "boss@x.it")).rejects.toThrow();
    await expect(deleteUser("real", "real@x.it")).rejects.toThrow();
    await expect(deleteUser("old", "new@x.it")).rejects.toThrow(/conferma/);
    expect(docs).toEqual(before);
    expect(authApi.deleteUser).not.toHaveBeenCalled();
  });
});

describe("/api/admin/users access", () => {
  it("is closed to everyone but the listed uids, and to all when none is listed", async () => {
    const body = { action: "remove-coach", uid: "new" };
    for (const uid of [null, "new", "old"]) {
      expect((await adminGet(request("/api/admin/users", uid))).status).toBe(403);
      expect((await adminPost(request("/api/admin/users", uid, body))).status).toBe(403);
    }
    // A coach can write their own coach doc: it must not make them admin.
    docs["coaches/new"] = { plan: "founder", exempt: true, admin: true };
    expect((await adminPost(request("/api/admin/users", "new", body))).status).toBe(403);
    vi.stubEnv("ADMIN_UIDS", "");
    expect((await adminPost(request("/api/admin/users", "boss", body))).status).toBe(403);
  });

  it("rejects ids that would change the document path", async () => {
    const r = await adminPost(request("/api/admin/users", "boss", { action: "remove-coach", uid: "a/b" }));
    expect(r.status).toBe(400);
  });
});

describe("POST /api/join", () => {
  const body = { coachId: "boss", athleteId: "ath", name: "Cinzia" };
  const post = async (uid: string | null, b: unknown = body) => {
    const r = await join(request("/api/join", uid, b));
    return [r.status, (await r.json()).error];
  };

  it("links a new account to a pending profile, groups included, and can be repeated", async () => {
    docs[PROFILE] = { name: "Cinzia", status: "pending" };
    docs["coaches/boss/groups/g"] = { memberIds: ["ath"], memberUids: [] };
    expect((await post("fresh"))[0]).toBe(200);
    expect((await post("fresh"))[0]).toBe(200);
    expect(docs[PROFILE]).toMatchObject({ athleteUid: "fresh", status: "active" });
    expect(docs["athleteAccess/fresh"]).toMatchObject({ athleteId: "ath", email: "fresh@x.it" });
  });

  it("refuses coaches, other people's profiles and accounts already linked elsewhere", async () => {
    expect(await post(null)).toEqual([401, "Non autorizzato"]);
    expect(await post("new")).toEqual([409, "IS_COACH"]);
    expect(await post("fresh")).toEqual([409, "ALREADY_LINKED"]);
    docs["athleteAccess/busy"] = { coachId: "x", athleteId: "y" };
    expect(await post("busy")).toEqual([409, "OTHER_COACH"]);
    expect(docs[PROFILE].athleteUid).toBe("old");
  });
});

describe("saveGarminConnection", () => {
  it("does not take a working link away from another account", async () => {
    await expect(saveGarminConnection("old", conn("G1"))).rejects.toBeInstanceOf(GarminAccountInUseError);
    expect(docs["garminUsers/G1"]).toEqual({ uid: "new" });
    expect(docs["athleteGarminTokens/old"]).toBeUndefined();
  });

  it("replaces an expired one and lets the same account reconnect", async () => {
    await saveGarminConnection("new", conn("G1"));
    docs["athleteGarminTokens/new"] = conn("G1", Date.now() - 1);
    await saveGarminConnection("old", conn("G1"));
    expect(docs["garminUsers/G1"]).toEqual({ uid: "old" });
    expect(docs["athleteGarminTokens/new"]).toBeUndefined();
  });
});
