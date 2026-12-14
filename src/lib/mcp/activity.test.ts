import { describe, expect, it } from "vitest";
import { compactJson, diffSnapshots, MAX_LOGGED_JSON, readCounts } from "./activity";
import type { ActivityEntry } from "./activity-data";
import { changeLine, groupActivity } from "./activity-view";

/** What the AI activity log keeps of a call, and how the website folds and words it. */

describe("compactJson", () => {
  it("keeps short inputs whole but drops anything named like a secret", () => {
    expect(JSON.parse(compactJson({ title: "Lunch", amountCents: 1250, accessToken: "ftm_x", password: "p" })!)).toEqual({ title: "Lunch", amountCents: 1250 });
    expect(compactJson({})).toBeNull();
  });

  it("cuts long text and long lists, and stays under the cap however big the input", () => {
    const kept = JSON.parse(compactJson({ note: "x".repeat(500), tags: Array.from({ length: 30 }, (_, i) => `t${i}`) })!);
    expect(kept.note).toHaveLength(201);
    expect(kept.tags).toHaveLength(21);
    expect(kept.tags[20]).toBe("… 10 more");
    const huge = compactJson(Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`field${i}`, "y".repeat(200)])))!;
    expect(huge.length).toBeLessThanOrEqual(MAX_LOGGED_JSON);
    expect(JSON.parse(huge)._trimmed).toBe(true);
  });
});

describe("readCounts", () => {
  it("counts each list an answer had and keeps none of its rows", () => {
    expect(readCounts({ transactions: [{ title: "Rent" }, { title: "Coffee" }], totals: { spentCents: 10 } })).toEqual({ transactions: 2 });
    expect(readCounts([1, 2, 3])).toEqual({ rows: 3 });
    expect(readCounts({ month: "2026-12" })).toBeNull();
  });
});

describe("diffSnapshots", () => {
  it("lists only the fields that moved, every field of a removed record, and nothing for a new one", () => {
    expect(diffSnapshots({ title: "Coffee", amountCents: 450, tags: ["a"] }, { title: "Coffee", amountCents: 525, tags: ["a", "b"] })).toEqual([
      { field: "amountCents", before: 450, after: 525 },
      { field: "tags", before: ["a"], after: ["a", "b"] },
    ]);
    expect(diffSnapshots({ title: "Dup" }, null)).toEqual([{ field: "title", before: "Dup", after: null }]);
    expect(diffSnapshots(null, { title: "New" })).toEqual([]);
  });
});

function entry(overrides: Partial<ActivityEntry>): ActivityEntry {
  return {
    id: Math.random().toString(36).slice(2),
    at: "2026-12-14T01:00:00.000Z",
    appId: "c1",
    app: "Claude (claude.ai)",
    tool: "search_transactions",
    title: "Search transactions",
    writes: false,
    ok: true,
    error: null,
    args: null,
    counts: null,
    details: [],
    changes: [],
    removed: false,
    targets: [],
    durationMs: 3,
    ...overrides,
  };
}

describe("groupActivity", () => {
  it("folds reads in a row by one app, and never folds a change", () => {
    const items = groupActivity([
      entry({ tool: "get_budgets" }),
      entry({ tool: "search_transactions" }),
      entry({ writes: true, tool: "update_transaction" }),
      entry({ tool: "get_budgets" }),
      entry({ tool: "get_budgets", appId: "c2" }),
    ]);
    expect(items.map((i) => (i.kind === "reads" ? `reads:${i.entries.length}` : "change"))).toEqual(["reads:2", "change", "reads:1", "reads:1"]);
  });
});

describe("changeLine", () => {
  it("says what moved, what was added, or why it was refused", () => {
    expect(changeLine(entry({ writes: true, changes: [{ field: "amountCents", before: 450, after: 525 }] }), "CAD")).toBe("Amount: $4.50 → $5.25");
    expect(changeLine(entry({ writes: true, args: { type: "expense", amountCents: 1250, title: "Lunch" } }), "CAD")).toBe("Lunch · $12.50 · expense");
    expect(changeLine(entry({ writes: true, ok: false, error: "This connection can only read." }), "CAD")).toBe("This connection can only read.");
  });
});
