import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrismaClient, User } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { copyMigratedDatabase } from "@/test-support/migrated-db";

/**
 * Settings → Security → Inactivity lock. Loosening it is what someone at a page left signed in
 * would do, so it must need a recent "Confirm it's you"; tightening it must not.
 */

const dir = mkdtempSync(join(tmpdir(), "inactivity-lock-"));
const url = `file:${join(dir, "lock.db")}`;
let db: PrismaClient;
let saveInactivityLockAction: typeof import("./inactivity-lock").saveInactivityLockAction;

const session = vi.hoisted(() => ({ user: null as User | null, identityFresh: false, stamped: 0 }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/inactivity-session", () => ({
  stampActivity: vi.fn(async () => {
    session.stamped += 1;
  }),
}));
vi.mock("@/lib/session", () => ({
  requireLoadedUser: vi.fn(async () => {
    const lock = await db.inactivityLockSetting.findUnique({ where: { userId: session.user!.id } });
    return { user: session.user, sid: "s1", inactivityLock: lock };
  }),
}));
vi.mock("@/lib/recent-identity", () => ({
  requireRecentIdentity: vi.fn(async () => {
    if (!session.identityFresh) throw new Error("Confirm it's you, then try again.");
    return { user: session.user };
  }),
}));

beforeAll(async () => {
  copyMigratedDatabase(url);
  process.env.DATABASE_URL = url;
  ({ prisma: db } = await import("@/lib/prisma"));
  ({ saveInactivityLockAction } = await import("./inactivity-lock"));
});

afterAll(async () => {
  await db?.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  session.identityFresh = false;
  session.stamped = 0;
  await db.user.deleteMany();
  session.user = await db.user.create({ data: { email: "lock@example.test", displayName: "Lock", role: "USER" } });
});

function fields(minutes: string | null, warningSeconds = "60") {
  const data = new FormData();
  if (minutes != null) {
    data.set("enabled", "on");
    data.set("minutes", minutes);
  }
  data.set("warningSeconds", warningSeconds);
  return data;
}

const saved = () => db.inactivityLockSetting.findUnique({ where: { userId: session.user!.id } });

describe("saveInactivityLockAction", () => {
  it("turns the lock on or tightens it without asking, and counts this login as active from now", async () => {
    expect(await saveInactivityLockAction(fields("30"))).toEqual({ ok: true });
    expect(await saveInactivityLockAction(fields("10", "120"))).toEqual({ ok: true });
    expect(await saved()).toMatchObject({ minutes: 10, warningSeconds: 120 });
    expect(session.stamped).toBe(2);
  });

  it("needs Confirm it's you to turn it off or lengthen it, and changes nothing without", async () => {
    await saveInactivityLockAction(fields("10"));
    expect(await saveInactivityLockAction(fields(null))).toEqual({ ok: false, error: "Confirm it's you, then try again." });
    expect(await saveInactivityLockAction(fields("60"))).toMatchObject({ ok: false });
    expect(await saved()).toMatchObject({ minutes: 10 });

    session.identityFresh = true;
    expect(await saveInactivityLockAction(fields(null))).toEqual({ ok: true });
    expect(await saved()).toBeNull();
  });

  it("refuses a warning that would come after the sign-out", async () => {
    expect(await saveInactivityLockAction(fields("1", "120"))).toMatchObject({ ok: false, error: expect.stringMatching(/before the sign-out/) });
    expect(await saved()).toBeNull();
  });
});
