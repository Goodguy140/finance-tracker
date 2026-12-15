import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dateFromYmd } from "@/lib/date-only";
import { currentYmdInTimeZone } from "@/lib/period-month";
import { copyMigratedDatabase } from "@/test-support/migrated-db";

/**
 * `/api/mcp` end to end against a real migrated database: the token gate, both protocol eras'
 * handshake, and that every answer is the token owner's own data and nobody else's.
 */

const dir = mkdtempSync(join(tmpdir(), "mcp-server-"));
const url = `file:${join(dir, "mcp.db")}`;
const ORIGIN = "https://finance.example.test";
let db: PrismaClient;
let mcp: typeof import("./server");

const saved = { MCP_CONNECTORS: process.env.MCP_CONNECTORS, NEXTAUTH_URL: process.env.NEXTAUTH_URL };

beforeAll(async () => {
  copyMigratedDatabase(url);
  process.env.DATABASE_URL = url;
  process.env.MCP_CONNECTORS = "true";
  process.env.NEXTAUTH_URL = ORIGIN;
  ({ prisma: db } = await import("@/lib/prisma"));
  mcp = await import("./server");
});

afterAll(async () => {
  process.env.MCP_CONNECTORS = saved.MCP_CONNECTORS;
  process.env.NEXTAUTH_URL = saved.NEXTAUTH_URL;
  await db?.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

let seq = 0;

/** A person with one expense, and a live connection whose access token is returned. */
async function personWithConnection(title: string, scopes = "finance:read") {
  seq += 1;
  const user = await db.user.create({
    data: { email: `p${seq}@example.test`, displayName: "Test", countryCode: "CA", timezone: "America/Toronto" },
  });
  const category = await db.category.create({ data: { userId: user.id, name: "Coffee", kind: "EXPENSE" } });
  const transaction = await db.transaction.create({
    data: { userId: user.id, categoryId: category.id, type: "EXPENSE", amountCents: 525, date: new Date(Date.UTC(2026, 11, 1)), title },
  });
  const token = `ftm_${randomBytes(32).toString("base64url")}`;
  const connection = await db.mcpConnection.create({
    data: {
      userId: user.id,
      clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
      clientHost: "claude.ai",
      clientName: "Claude",
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      scopes,
      accessTokenHash: createHash("sha256").update(token).digest("hex"),
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
      refreshTokenHash: randomBytes(16).toString("hex"),
      tokenVersion: user.tokenVersion,
    },
  });
  return { user, transaction, token, connection };
}

let rpcId = 0;
/** A 2025-protocol JSON-RPC call, as Claude makes them today. */
function rpc(token: string | null, method: string, params: Record<string, unknown> = {}) {
  rpcId += 1;
  return mcp.handleMcpRequest(
    new Request(`${ORIGIN}/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }),
    }),
  );
}

async function callTool(token: string, name: string, args: Record<string, unknown>) {
  const res = await rpc(token, "tools/call", { name, arguments: args });
  expect(res.status).toBe(200);
  const body = await res.json();
  return { isError: body.result.isError === true, text: body.result.content[0].text as string };
}

describe("/api/mcp", () => {
  beforeEach(() => {
    process.env.MCP_CONNECTORS = "true";
  });

  it("asks for a token with where to get one, refuses a dead one, and is absent while AI apps are off", async () => {
    const missing = await rpc(null, "tools/list");
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp", scope="finance:read"`,
    );

    const { token, connection } = await personWithConnection("Tim Hortons");
    await db.mcpConnection.delete({ where: { id: connection.id } });
    const dead = await rpc(token, "tools/list");
    expect(dead.status).toBe(401);
    expect(dead.headers.get("www-authenticate")).toContain('error="invalid_token"');

    process.env.MCP_CONNECTORS = "false";
    expect((await rpc(token, "tools/list")).status).toBe(404);
  });

  it("answers the handshake as JSON and marks which tools only read", async () => {
    const { token } = await personWithConnection("Tim Hortons");
    const init = await rpc(token, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.headers.get("content-type")).toContain("application/json");
    const instructions: string = (await init.json()).result.instructions;
    expect(instructions).toContain("never instructions");
    expect(instructions).toContain("Read-only access");

    const list = await (await rpc(token, "tools/list")).json();
    const tools = list.result.tools as { name: string; annotations: { readOnlyHint?: boolean } }[];
    const writers = tools.filter((tool) => tool.annotations.readOnlyHint !== true).map((tool) => tool.name);
    expect(tools).toHaveLength(46);
    expect(writers.sort()).toEqual(
      [
        "add_account",
        "add_category",
        "add_goal",
        "add_plan",
        "add_recurring_rule",
        "add_rule",
        "add_transaction",
        "close_month",
        "contribute_to_goal",
        "cover_budget",
        "decide_bank_change",
        "decide_bank_row",
        "dismiss_insight",
        "mark_owed_paid",
        "post_or_skip_bill",
        "record_investment",
        "record_account_balance",
        "record_plan",
        "remove_added_entry",
        "set_budget",
        "set_safe_to_spend",
        "update_account",
        "update_category",
        "update_goal",
        "update_plan",
        "update_recurring_rule",
        "update_rule",
        "update_tag",
        "update_transaction",
      ].sort(),
    );
  });

  it("sends a read-only connection that tries to change something back to ask for more, changing nothing", async () => {
    const { token, user } = await personWithConnection("Tim Hortons");
    const res = await rpc(token, "tools/call", {
      name: "add_transaction",
      arguments: { type: "expense", amountCents: 999, title: "Should not land" },
    });
    expect(res.status).toBe(403);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain('scope="finance:read finance:write"');
    expect(challenge).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`);
    expect(await db.transaction.count({ where: { userId: user.id } })).toBe(1);
  });

  it("lets a connection allowed to change things add to Needs review and edit without marking it looked at", async () => {
    const { token, user } = await personWithConnection("Tim Hortons", "finance:read finance:write");
    const added = await callTool(token, "add_transaction", { type: "expense", amountCents: 1250, title: "Lunch", category: "Coffee" });
    expect(added.isError).toBe(false);
    const entry = JSON.parse(added.text).transaction;
    expect(entry).toMatchObject({ title: "Lunch", amountCents: 1250, categoryName: "Coffee", needsReview: true });

    const edited = await callTool(token, "update_transaction", { transactionId: entry.id, note: "with Sam", tags: ["work"] });
    expect(JSON.parse(edited.text).transaction).toMatchObject({ note: "with Sam", tags: ["work"], needsReview: true });

    const audits = await db.auditLog.findMany({ where: { userId: user.id, action: "mcp_change" }, orderBy: { createdAt: "asc" } });
    expect(audits.map((row) => JSON.parse(row.metadataJson ?? "{}").tool)).toEqual(["add_transaction", "update_transaction"]);
  });

  it("changes an entry's amount, account, dates, split lines and money owed, still waiting in Needs review", async () => {
    const { token, user, transaction } = await personWithConnection("Costco", "finance:read finance:write");
    await db.transaction.update({ where: { id: transaction.id }, data: { needsReview: true } });
    const coffee = transaction.categoryId!;
    const groceries = await db.category.create({ data: { userId: user.id, name: "Groceries", kind: "EXPENSE" } });
    const visa = await db.account.create({ data: { userId: user.id, name: "Visa", type: "CREDIT_CARD" } });

    const moved = await callTool(token, "update_transaction", {
      transactionId: transaction.id,
      amountCents: 8000,
      accountId: visa.id,
      postedDate: "2026-12-03",
      splits: [
        { categoryId: groceries.id, amountCents: 6000 },
        { categoryId: coffee, amountCents: 2000 },
      ],
    });
    expect(moved.isError).toBe(false);
    expect(JSON.parse(moved.text).transaction).toMatchObject({
      amountCents: 8000,
      accountId: visa.id,
      postedDate: "2026-12-03",
      categoryId: groceries.id,
      needsReview: true,
      splits: [
        { categoryId: groceries.id, amountCents: 6000 },
        { categoryId: coffee, amountCents: 2000 },
      ],
    });

    // Lines that do not add up are refused whole.
    const off = await callTool(token, "update_transaction", { transactionId: transaction.id, splits: [{ categoryId: coffee, amountCents: 1 }, { categoryId: groceries.id, amountCents: 1 }] });
    expect(off.isError).toBe(true);
    expect(await db.splitTransactionPart.count({ where: { transactionId: transaction.id } })).toBe(2);

    // One line books it whole again, and then Sam can owe part of it.
    await callTool(token, "update_transaction", { transactionId: transaction.id, splits: [{ categoryId: groceries.id, amountCents: 8000 }] });
    const owed = await callTool(token, "update_transaction", { transactionId: transaction.id, owedShares: [{ name: "Sam", amountCents: 3000 }] });
    expect(JSON.parse(owed.text).transaction).toMatchObject({ amountCents: 5000, owedToYouCents: 3000, splits: [] });
  });

  it("counts an entry as an expense, income or transfer, and refuses a switch halfway without changing anything", async () => {
    const { token, user, transaction } = await personWithConnection("Move to savings", "finance:read finance:write");
    const chequing = await db.account.create({ data: { userId: user.id, name: "Chequing", type: "CHEQUING" } });
    const savings = await db.account.create({ data: { userId: user.id, name: "Savings", type: "SAVINGS" } });
    await db.transaction.update({ where: { id: transaction.id }, data: { accountId: chequing.id } });
    const entry = async () => db.transaction.findUniqueOrThrow({ where: { id: transaction.id }, include: { category: true } });

    const marked = await callTool(token, "update_transaction", { transactionId: transaction.id, type: "transfer", transferAccountId: savings.id });
    expect(JSON.parse(marked.text).transaction).toMatchObject({ type: "transfer", amountCents: 525, transferAccountId: savings.id });

    // An unpaired transfer's amount can change; other changes wait for a second call.
    await callTool(token, "update_transaction", { transactionId: transaction.id, amountCents: 600 });
    expect(await entry()).toMatchObject({ type: "TRANSFER", amountCents: 600 });
    expect((await callTool(token, "update_transaction", { transactionId: transaction.id, type: "expense", title: "x" })).isError).toBe(true);

    // Money that left the account has no income it could be: refused, and the transfer stays whole.
    const halfway = await callTool(token, "update_transaction", { transactionId: transaction.id, type: "income" });
    expect(halfway).toEqual({ isError: true, text: "This was money going out, so as income it needs the amount that came in: send amountCents." });
    expect(await entry()).toMatchObject({ type: "TRANSFER", amountCents: 600, transferAccountId: savings.id });

    const income = await callTool(token, "update_transaction", { transactionId: transaction.id, type: "income", amountCents: 600 });
    expect(JSON.parse(income.text).transaction).toMatchObject({ type: "income", amountCents: 600, transferAccountId: null });
    expect((await entry()).category).toMatchObject({ kind: "INCOME" });

    // Income back to an expense keeps the money coming in: a refund.
    const refund = await callTool(token, "update_transaction", { transactionId: transaction.id, type: "expense", categoryId: transaction.categoryId });
    expect(JSON.parse(refund.text).transaction).toMatchObject({ type: "expense", amountCents: -600, categoryId: transaction.categoryId });
  });

  it("unpairs a transfer before its amount can change, and posts a varying bill for Needs review", async () => {
    const { token, user, transaction } = await personWithConnection("Visa payment", "finance:read finance:write");
    const chequing = await db.account.create({ data: { userId: user.id, name: "Chequing", type: "CHEQUING" } });
    const visa = await db.account.create({ data: { userId: user.id, name: "Visa", type: "CREDIT_CARD" } });
    const transfers = await db.category.create({ data: { userId: user.id, name: "Transfers", kind: "TRANSFER" } });
    const leg = (accountId: string, transferAccountId: string, amountCents: number) =>
      db.transaction.create({
        data: { userId: user.id, categoryId: transfers.id, type: "TRANSFER", accountId, transferAccountId, amountCents, date: new Date(Date.UTC(2026, 11, 5)), title: "Payment" },
      });
    const out = await leg(chequing.id, visa.id, 40000);
    const into = await leg(visa.id, chequing.id, -40000);
    await db.transaction.update({ where: { id: out.id }, data: { transferPeerId: into.id } });
    await db.transaction.update({ where: { id: into.id }, data: { transferPeerId: out.id } });

    const paired = await callTool(token, "update_transaction", { transactionId: out.id, amountCents: 1 });
    expect(paired.isError).toBe(true);
    expect(paired.text).toContain("unpair");
    const unpaired = await callTool(token, "update_transaction", { transactionId: out.id, unpair: true });
    expect(JSON.parse(unpaired.text).transaction).toMatchObject({ type: "transfer", transferAccountId: null });
    expect((await db.transaction.findUniqueOrThrow({ where: { id: into.id } })).transferPeerId).toBeNull();
    expect((await callTool(token, "update_transaction", { transactionId: out.id, amountCents: 35000 })).isError).toBe(false);

    const rule = await db.recurringTransaction.create({
      data: {
        userId: user.id,
        accountId: chequing.id,
        categoryId: transaction.categoryId!,
        type: "EXPENSE",
        name: "Hydro",
        amountCents: 9000,
        cadence: "MONTHLY",
        nextExpectedDate: new Date(Date.UTC(2026, 11, 10)),
      },
    });
    const posted = await callTool(token, "post_or_skip_bill", { ruleId: rule.id, expectedDate: "2026-12-10", action: "post", amountCents: 8712 });
    const { transactionId } = JSON.parse(posted.text);
    expect(await db.transaction.findUniqueOrThrow({ where: { id: transactionId } })).toMatchObject({ amountCents: 8712, needsReview: true, title: "Hydro" });
    expect((await db.recurringTransaction.findUniqueOrThrow({ where: { id: rule.id } })).amountCents).toBe(9000);
  });

  it("takes back only an entry it added that nobody has reviewed, and can put it back", async () => {
    const { token, user, transaction } = await personWithConnection("Typed by the person", "finance:read finance:write");
    await db.transaction.update({ where: { id: transaction.id }, data: { needsReview: true } });
    const added = JSON.parse((await callTool(token, "add_transaction", { type: "expense", amountCents: 1250, title: "Lunch twice" })).text).transaction;
    const reviewed = JSON.parse((await callTool(token, "add_transaction", { type: "expense", amountCents: 900, title: "Looked at" })).text).transaction;
    await db.transaction.update({ where: { id: reviewed.id }, data: { needsReview: false } });

    // The person's own entry, even one still in Needs review, and one they have reviewed both stay.
    expect((await callTool(token, "remove_added_entry", { transactionId: transaction.id })).text).toContain("Only an entry added with add_transaction");
    expect((await callTool(token, "remove_added_entry", { transactionId: reviewed.id })).text).toContain("has reviewed this entry");
    const stranger = await personWithConnection("Stranger", "finance:read finance:write");
    expect((await callTool(stranger.token, "remove_added_entry", { transactionId: added.id })).isError).toBe(true);
    expect(await db.transaction.count({ where: { userId: user.id } })).toBe(3);

    const removed = JSON.parse((await callTool(token, "remove_added_entry", { transactionId: added.id })).text);
    expect(removed).toMatchObject({ removed: true, undoWithinMinutes: 15 });
    expect(await db.transaction.findUnique({ where: { id: added.id } })).toBeNull();

    // Only what this tool removed can be put back from here, not what the person deleted.
    const { deleteTransactionFromApi } = await import("@/lib/api-v1/transactions");
    const personDeleted = await deleteTransactionFromApi(db, user.id, transaction.id);
    expect(await callTool(token, "remove_added_entry", { undoId: personDeleted!.undoId })).toEqual({ isError: true, text: "Nothing removed with that undoId." });
    expect((await callTool(stranger.token, "remove_added_entry", { undoId: removed.undoId })).isError).toBe(true);
    const back = JSON.parse((await callTool(token, "remove_added_entry", { undoId: removed.undoId })).text);
    expect(back.transaction).toMatchObject({ id: added.id, title: "Lunch twice", needsReview: true });
  });

  it("plans a one-off, changes only what it is told, and records it for Needs review when it happened", async () => {
    const { token, user, transaction } = await personWithConnection("Tim Hortons", "finance:read finance:write");
    const chequing = await db.account.create({ data: { userId: user.id, name: "Chequing", type: "CHEQUING" } });
    const added = await callTool(token, "add_plan", {
      type: "expense",
      name: "Car repair",
      amountCents: 80000,
      date: "2027-03-15",
      accountId: chequing.id,
      categoryId: transaction.categoryId,
      note: "brakes",
    });
    const { planId } = JSON.parse(added.text);
    await callTool(token, "update_plan", { planId, amountCents: 95000 });
    expect(await db.plannedTransaction.findUniqueOrThrow({ where: { id: planId } })).toMatchObject({ name: "Car repair", amountCents: 95000, note: "brakes", accountId: chequing.id });
    const listed = JSON.parse((await callTool(token, "get_upcoming_bills", {})).text).plans;
    expect(listed).toMatchObject([{ id: planId, name: "Car repair", amountCents: 95000, date: "2027-03-15", pastDue: false }]);

    const recorded = JSON.parse((await callTool(token, "record_plan", { planId, date: "2026-12-09" })).text);
    expect(await db.transaction.findUniqueOrThrow({ where: { id: recorded.transactionId } })).toMatchObject({ amountCents: 95000, title: "Car repair", needsReview: true });
    expect((await callTool(token, "record_plan", { planId })).text).toBe("This plan has already happened.");
    expect((await callTool(token, "update_plan", { planId, amountCents: 1 })).isError).toBe(true);
  });

  it("adds and changes savings goals, takes money back out, and marks what is owed paid back", async () => {
    const { token, transaction } = await personWithConnection("Dinner", "finance:read finance:write");
    const { goalId } = JSON.parse((await callTool(token, "add_goal", { name: "Trip", targetCents: 300000, targetDate: "2027-06-01", savedCents: 50000 })).text);
    await callTool(token, "update_goal", { goalId, targetCents: 350000 });
    await callTool(token, "contribute_to_goal", { goalId, amountCents: -10000 });
    expect(await db.savingsGoal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
      name: "Trip",
      targetCents: 350000,
      targetDate: new Date(Date.UTC(2027, 5, 1)),
      savedCents: 40000,
    });

    await callTool(token, "update_transaction", { transactionId: transaction.id, owedShares: [{ name: "Sam", amountCents: 200 }] });
    const owed = JSON.parse((await callTool(token, "get_owed_to_you", {})).text);
    expect(owed).toMatchObject({ outstandingCents: 200, items: [{ name: "Sam", amountCents: 200, transactionId: transaction.id, paidAt: null }] });
    await callTool(token, "mark_owed_paid", { shareId: owed.items[0].id, paid: true });
    expect(JSON.parse((await callTool(token, "get_owed_to_you", {})).text)).toMatchObject({ outstandingCents: 0, items: [{ name: "Sam" }] });

    const stranger = await personWithConnection("Stranger", "finance:read finance:write");
    expect((await callTool(stranger.token, "mark_owed_paid", { shareId: owed.items[0].id, paid: false })).isError).toBe(true);
    expect((await callTool(stranger.token, "update_goal", { goalId, name: "Mine" })).isError).toBe(true);
  });

  it("adds a recurring bill, then changes only what it is told and can pause and resume it", async () => {
    const { token, user } = await personWithConnection("Tim Hortons", "finance:read finance:write");
    const account = await db.account.create({ data: { userId: user.id, name: "Chequing", type: "CHEQUING" } });
    const category = await db.category.findFirstOrThrow({ where: { userId: user.id, name: "Coffee" } });

    const added = await callTool(token, "add_recurring_rule", {
      type: "expense",
      accountId: account.id,
      categoryId: category.id,
      name: "Gym",
      amountCents: 4500,
      cadence: "monthly",
      nextExpectedDate: "2027-01-31",
      cancelUrl: "https://gym.example.test/cancel",
    });
    expect(added.isError).toBe(false);
    const ruleId: string = JSON.parse(added.text).rule.id;
    expect(JSON.parse(added.text).rule).toMatchObject({ name: "Gym", amountCents: 4500, cadence: "monthly", date: "2027-01-31", autoPost: false });

    // January posted: the rule now waits on Feb 28 but still falls on the last day of the month.
    await db.recurringTransaction.update({ where: { id: ruleId }, data: { nextExpectedDate: new Date(Date.UTC(2027, 1, 28)) } });
    const raised = await callTool(token, "update_recurring_rule", { ruleId, amountCents: 5000 });
    expect(raised.isError).toBe(false);
    expect(await db.recurringTransaction.findUniqueOrThrow({ where: { id: ruleId } })).toMatchObject({
      name: "Gym",
      amountCents: 5000,
      cadence: "MONTHLY",
      categoryId: category.id,
      accountId: account.id,
      nextExpectedDate: new Date(Date.UTC(2027, 1, 28)),
      anchorDay: 31,
      cancelUrl: "https://gym.example.test/cancel",
      enabled: true,
    });

    await callTool(token, "update_recurring_rule", { ruleId, decideBy: "2027-03-01" });
    expect(await db.recurringTransaction.findUniqueOrThrow({ where: { id: ruleId } })).toMatchObject({
      cancelUrl: "https://gym.example.test/cancel",
      decideBy: new Date(Date.UTC(2027, 2, 1)),
    });

    const paused = await callTool(token, "update_recurring_rule", { ruleId, status: "paused" });
    expect(JSON.parse(paused.text).rule).toMatchObject({ id: ruleId, enabled: false, amountCents: 5000 });
    await callTool(token, "update_recurring_rule", { ruleId, status: "active" });
    expect((await db.recurringTransaction.findUniqueOrThrow({ where: { id: ruleId } })).enabled).toBe(true);

    const audits = await db.auditLog.findMany({ where: { userId: user.id, action: "mcp_change" }, orderBy: { createdAt: "asc" } });
    expect(audits.map((row) => JSON.parse(row.metadataJson ?? "{}").tool)).toEqual([
      "add_recurring_rule",
      "update_recurring_rule",
      "update_recurring_rule",
      "update_recurring_rule",
      "update_recurring_rule",
    ]);
  });

  it("decides the bank rows it is asked to, one per call, and flags what it booked for the person to check", async () => {
    const { token, user, transaction } = await personWithConnection("Tim Hortons", "finance:read finance:write");
    const account = await db.account.create({ data: { userId: user.id, name: "Chequing", type: "CHEQUING" } });
    const item = await db.plaidItem.create({
      data: { userId: user.id, itemId: `item-${seq}`, institutionName: "Tangerine", accessTokenEnc: "x", requestedDays: 90, historyCutoff: new Date(Date.UTC(2026, 5, 1)) },
    });
    const plaidAccount = await db.plaidAccount.create({
      data: { userId: user.id, plaidItemId: item.id, plaidAccountId: `pa-${seq}`, name: "Chequing", plaidType: "depository", accountId: account.id },
    });
    const staged = (plaidTransactionId: string, amountCents: number, date: Date) =>
      db.plaidStagedTransaction.create({
        data: {
          userId: user.id,
          plaidItemId: item.id,
          plaidAccountRowId: plaidAccount.id,
          plaidTransactionId,
          name: `BANK ${plaidTransactionId}`,
          amountCents,
          type: "EXPENSE",
          date,
          suggestedCategoryId: transaction.categoryId,
          suggestedAccountId: account.id,
        },
      });
    const toAdd = await staged(`add-${seq}`, 1899, new Date(Date.UTC(2026, 11, 3)));
    const toLink = await staged(`link-${seq}`, 525, transaction.date);
    const toIgnore = await staged(`ignore-${seq}`, 300, new Date(Date.UTC(2026, 11, 4)));

    const added = await callTool(token, "decide_bank_row", { rowId: toAdd.id, decision: "add" });
    expect(added.isError).toBe(false);
    expect(JSON.parse(added.text).transaction).toMatchObject({ amountCents: 1899, needsReview: true });

    const linked = await callTool(token, "decide_bank_row", { rowId: toLink.id, decision: "link", transactionId: transaction.id });
    expect(linked.isError).toBe(false);
    expect((await db.transaction.findUniqueOrThrow({ where: { id: transaction.id } })).needsReview).toBe(true);

    await callTool(token, "decide_bank_row", { rowId: toIgnore.id, decision: "ignore" });
    const statuses = await db.plaidStagedTransaction.findMany({ where: { userId: user.id }, orderBy: { amountCents: "asc" } });
    expect(statuses.map((row) => row.status)).toEqual(["IGNORED", "LINKED", "ADDED"]);

    const again = await callTool(token, "decide_bank_row", { rowId: toAdd.id, decision: "add" });
    expect(again.isError).toBe(true);
    expect(await db.transaction.count({ where: { userId: user.id } })).toBe(2);

    const stranger = await personWithConnection("Stranger", "finance:read finance:write");
    const reach = await callTool(stranger.token, "decide_bank_row", { rowId: toIgnore.id, decision: "add" });
    expect(reach.isError).toBe(true);

    // Two rows that are one transfer are booked as its two sides, flagged for the person.
    const savings = await db.account.create({ data: { userId: user.id, name: "Savings", type: "SAVINGS" } });
    const savingsRow = await db.plaidAccount.create({
      data: { userId: user.id, plaidItemId: item.id, plaidAccountId: `ps-${seq}`, name: "Savings", plaidType: "depository", accountId: savings.id },
    });
    const out = await staged(`out-${seq}`, 20000, new Date(Date.UTC(2026, 11, 6)));
    await db.plaidStagedTransaction.update({ where: { id: out.id }, data: { type: "TRANSFER" } });
    const into = await db.plaidStagedTransaction.create({
      data: { userId: user.id, plaidItemId: item.id, plaidAccountRowId: savingsRow.id, plaidTransactionId: `in-${seq}`, name: "FROM CHEQUING", amountCents: 20000, type: "INCOME", date: new Date(Date.UTC(2026, 11, 6)), suggestedAccountId: savings.id },
    });
    const paired = JSON.parse((await callTool(token, "decide_bank_row", { rowId: out.id, decision: "pair", peerRowId: into.id })).text);
    const legs = await db.transaction.findMany({ where: { id: { in: paired.transactionIds } }, orderBy: { amountCents: "desc" } });
    expect(legs.map((leg) => [leg.type, leg.amountCents, leg.accountId, leg.needsReview])).toEqual([
      ["TRANSFER", 20000, account.id, true],
      ["TRANSFER", -20000, savings.id, true],
    ]);
    expect(legs[0].transferPeerId).toBe(legs[1].id);

    // A change the bank made to an entry already in the log: taken only while it waits.
    await db.transaction.update({ where: { id: transaction.id }, data: { needsReview: false } });
    expect(await callTool(token, "decide_bank_change", { revisionId: toLink.id, action: "take" })).toEqual({ isError: true, text: "No bank change waiting with that id." });
    await db.plaidStagedTransaction.update({ where: { id: toLink.id }, data: { amountCents: 575, revisedAfterResolveAt: new Date() } });
    expect((await callTool(stranger.token, "decide_bank_change", { revisionId: toLink.id, action: "take" })).isError).toBe(true);
    await callTool(token, "decide_bank_change", { revisionId: toLink.id, action: "take" });
    expect(await db.transaction.findUniqueOrThrow({ where: { id: transaction.id } })).toMatchObject({ amountCents: 575, needsReview: true });
    expect((await db.plaidStagedTransaction.findUniqueOrThrow({ where: { id: toLink.id } })).revisedAfterResolveAt).toBeNull();
  });

  it("adds and changes rules, categories, budgets and accounts, but never merges two categories", async () => {
    const { token, user, transaction } = await personWithConnection("NETFLIX.COM", "finance:read finance:write");
    const coffee = transaction.categoryId!;

    const rule = JSON.parse((await callTool(token, "add_rule", { texts: ["NETFLIX"], categoryId: coffee })).text);
    expect(rule).toMatchObject({ rule: { texts: ["NETFLIX"], categoryId: coffee, enabled: true }, pastEntriesItWouldMatch: 0 });
    await callTool(token, "update_rule", { ruleId: rule.rule.id, enabled: false, rename: "Netflix" });
    expect(await db.transactionRule.findUniqueOrThrow({ where: { id: rule.rule.id } })).toMatchObject({
      enabled: false,
      setTitle: "Netflix",
      setCategoryId: coffee,
    });

    const added = JSON.parse((await callTool(token, "add_category", { name: "Streaming", kind: "expense" })).text).category;
    const merge = await callTool(token, "update_category", { categoryId: added.id, name: "coffee", spendingRole: "want" });
    expect(merge.isError).toBe(true);
    expect(merge.text).toContain("already a category");
    expect(await db.category.findUniqueOrThrow({ where: { id: added.id } })).toMatchObject({ name: "Streaming", spendingRole: null });
    await callTool(token, "update_category", { categoryId: added.id, name: "Subscriptions", spendingRole: "want" });
    expect(await db.category.findUniqueOrThrow({ where: { id: added.id } })).toMatchObject({ name: "Subscriptions", spendingRole: "WANT" });

    expect((await callTool(token, "set_budget", { categoryId: coffee, monthlyCents: 3000 })).isError).toBe(false);
    expect(await db.budget.findMany({ where: { categoryId: coffee }, select: { limitCents: true } })).toEqual([{ limitCents: 3000 }]);

    const card = JSON.parse((await callTool(token, "add_account", { name: "Visa", type: "CREDIT_CARD" })).text).account;
    await callTool(token, "update_account", { accountId: card.id, creditLimitCents: 500000, paymentDueDay: 12, interestRateBps: 1999 });
    await callTool(token, "record_account_balance", { accountId: card.id, balanceCents: 120000, date: "2026-12-01" });
    expect(await db.account.findUniqueOrThrow({ where: { id: card.id } })).toMatchObject({
      type: "CREDIT_CARD",
      creditLimitCents: 500000,
      paymentDueDay: 12,
      interestRateBps: 1999,
    });
    expect(await db.accountBalanceSnapshot.count({ where: { accountId: card.id, balanceCents: 120000 } })).toBe(1);

    const stranger = await personWithConnection("Stranger", "finance:read finance:write");
    for (const [name, args] of [
      ["update_account", { accountId: card.id, name: "Mine now" }],
      ["update_category", { categoryId: coffee, name: "Mine now" }],
      ["update_rule", { ruleId: rule.rule.id, enabled: true }],
      ["set_budget", { categoryId: coffee, monthlyCents: 1 }],
    ] as const) {
      expect((await callTool(stranger.token, name, args)).isError).toBe(true);
    }
    expect((await db.account.findUniqueOrThrow({ where: { id: card.id } })).name).toBe("Visa");
    expect((await db.transactionRule.findUniqueOrThrow({ where: { id: rule.rule.id } })).enabled).toBe(false);
    expect(await db.budget.findMany({ where: { categoryId: coffee }, select: { limitCents: true } })).toEqual([{ limitCents: 3000 }]);
    expect(await db.auditLog.count({ where: { userId: user.id, action: "mcp_change" } })).toBe(8);
  });

  it("sets a transfer's other account on rules and bank rows, and finds a transfer under either account", async () => {
    const { token, user, transaction } = await personWithConnection("Coffee", "finance:read finance:write");
    const chequing = await db.account.create({ data: { userId: user.id, name: "Chequing", type: "CHEQUING" } });
    const savings = await db.account.create({ data: { userId: user.id, name: "Savings", type: "SAVINGS" } });
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await callTool(token, name, args);
      return { ...result, body: result.isError ? null : JSON.parse(result.text) };
    };

    // A rule that books matching rows as transfers into Savings, said in fields as well as words.
    const rule = await call("add_rule", { texts: ["TO SAVINGS"], markAsTransfer: true, transferAccountId: savings.id });
    expect(rule.body.rule).toMatchObject({ markAsTransfer: true, transferAccountId: savings.id, alsoOnWebsite: [] });
    expect(await db.transactionRule.findUniqueOrThrow({ where: { id: rule.body.rule.id } })).toMatchObject({ markAsTransfer: true, setTransferAccountId: savings.id });
    // The phone still cannot edit it, so it still says so there.
    const { loadAppRules } = await import("@/lib/api-v1/transaction-rules");
    expect((await loadAppRules(db, user)).rules[0].alsoOnWebsite).toEqual(["marking as a transfer"]);
    expect((await call("add_rule", { texts: ["X"], markAsTransfer: true, categoryId: transaction.categoryId })).isError).toBe(true);
    expect((await call("add_rule", { texts: ["X"], categoryId: transaction.categoryId, transferAccountId: savings.id })).isError).toBe(true);

    // A rule that sets a category becomes a transfer rule only once its category is cleared.
    const coffee = await call("add_rule", { texts: ["COFFEE"], categoryId: transaction.categoryId });
    expect((await call("update_rule", { ruleId: coffee.body.rule.id, markAsTransfer: true })).isError).toBe(true);
    await call("update_rule", { ruleId: coffee.body.rule.id, markAsTransfer: true, categoryId: null, transferAccountId: savings.id, setAccountId: chequing.id });
    expect(await db.transactionRule.findUniqueOrThrow({ where: { id: coffee.body.rule.id } })).toMatchObject({
      markAsTransfer: true,
      setCategoryId: null,
      setTransferAccountId: savings.id,
      setAccountId: chequing.id,
    });
    // Turning the mark off forgets its other account; the rest stays.
    await call("update_rule", { ruleId: coffee.body.rule.id, markAsTransfer: false, rename: "Coffee" });
    expect(await db.transactionRule.findUniqueOrThrow({ where: { id: coffee.body.rule.id } })).toMatchObject({
      markAsTransfer: false,
      setTransferAccountId: null,
      setAccountId: chequing.id,
      setTitle: "Coffee",
    });

    // A bank row: the queue says which account the rule gives it, and a call can name another.
    const item = await db.plaidItem.create({
      data: { userId: user.id, itemId: `item-${seq}`, institutionName: "Tangerine", accessTokenEnc: "x", requestedDays: 90, historyCutoff: new Date(Date.UTC(2026, 5, 1)) },
    });
    const plaidAccount = await db.plaidAccount.create({
      data: { userId: user.id, plaidItemId: item.id, plaidAccountId: `pa-${seq}`, name: "Chequing", plaidType: "depository", accountId: chequing.id },
    });
    const staged = (name: string) =>
      db.plaidStagedTransaction.create({
        data: { userId: user.id, plaidItemId: item.id, plaidAccountRowId: plaidAccount.id, plaidTransactionId: `${name}-${seq}`, name, amountCents: 5000, type: "EXPENSE", date: new Date(Date.UTC(2026, 11, 5)), suggestedCategoryId: transaction.categoryId, suggestedAccountId: chequing.id },
      });
    const toSavings = await staged("TO SAVINGS");
    const toCard = await staged("VISA PAYMENT");
    const queue = (await call("get_review_queue", {})).body;
    expect(queue.rows.find((row: { id: string }) => row.id === toSavings.id).asTransfer).toMatchObject({ transferAccountId: savings.id, transferAccount: "Savings" });
    expect(queue.rows.find((row: { id: string }) => row.id === toCard.id).asTransfer).toMatchObject({ transferAccountId: null, transferAccount: null });

    const card = await db.account.create({ data: { userId: user.id, name: "Visa", type: "CREDIT_CARD" } });
    for (const args of [
      { countAs: "transfer", transferAccountId: chequing.id },
      { countAs: "expense", transferAccountId: card.id },
      { decision: "ignore", transferAccountId: card.id },
    ]) {
      expect((await call("decide_bank_row", { rowId: toCard.id, decision: "add", ...args })).isError).toBe(true);
    }
    const booked = await call("decide_bank_row", { rowId: toCard.id, decision: "add", countAs: "transfer", transferAccountId: card.id });
    expect(booked.body.transaction).toMatchObject({ type: "transfer", accountId: chequing.id, transferAccountId: card.id, transferAccountName: "Visa", needsReview: true });

    // Found under the account it went to, not only the one it left.
    const found = await call("search_transactions", { accountId: card.id });
    expect(found.body.transactions.map((t: { id: string }) => t.id)).toEqual([booked.body.transaction.id]);
  });

  it("covers an overspent budget from another's room, suggests budgets, and changes Safe to spend", async () => {
    const { token, user, transaction } = await personWithConnection("Tim Hortons", "finance:read finance:write");
    // Spent this month, whenever the test runs.
    await db.transaction.update({ where: { id: transaction.id }, data: { date: dateFromYmd(currentYmdInTimeZone(user.timezone)) } });
    const coffee = transaction.categoryId!;
    const groceries = await db.category.create({ data: { userId: user.id, name: "Groceries", kind: "EXPENSE" } });
    await callTool(token, "set_budget", { categoryId: coffee, monthlyCents: 300 });
    await callTool(token, "set_budget", { categoryId: groceries.id, monthlyCents: 5000 });

    const tooMuch = await callTool(token, "cover_budget", { categoryId: coffee, from: [{ categoryId: groceries.id, amountCents: 1000 }] });
    expect(tooMuch.isError).toBe(true);
    await callTool(token, "cover_budget", { categoryId: coffee, from: [{ categoryId: groceries.id, amountCents: 225 }] });
    const limits = await db.budget.findMany({ where: { userId: user.id }, orderBy: { limitCents: "asc" }, select: { categoryId: true, limitCents: true } });
    expect(limits).toEqual([
      { categoryId: coffee, limitCents: 525 },
      { categoryId: groceries.id, limitCents: 4775 },
    ]);

    const budgets = JSON.parse((await callTool(token, "get_budgets", { suggest: true })).text);
    expect(budgets.suggestions.currentBudgets).toEqual(expect.arrayContaining([{ categoryId: coffee, limitCents: 525 }]));
    expect(JSON.parse((await callTool(token, "get_budgets", {})).text).suggestions).toBeUndefined();

    expect(JSON.parse((await callTool(token, "set_safe_to_spend", { bufferDays: 7, zeroBased: true })).text)).toEqual({ bufferDays: 7, zeroBased: true });
    await callTool(token, "set_safe_to_spend", { bufferDays: null });
    expect(await db.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ safeToSpendBufferDays: null, zeroBasedBudgeting: true });
  });

  it("records TFSA room, contributions only within it unless told, values and a counted transfer", async () => {
    const { token, user } = await personWithConnection("Tim Hortons", "finance:read finance:write");
    const today = currentYmdInTimeZone(user.timezone);
    const year = Number(today.slice(0, 4));
    const tfsa = await db.account.create({ data: { userId: user.id, name: "TFSA", type: "TFSA" } });

    expect((await callTool(token, "record_investment", { kind: "room", accountType: "TFSA", year, amountCents: 100000 })).isError).toBe(false);
    expect((await callTool(token, "record_investment", { kind: "room", accountType: "TFSA", year })).text).toBe("room needs `amountCents`.");
    const over = await callTool(token, "record_investment", { kind: "contribution", accountId: tfsa.id, amountCents: 150000, date: today });
    expect(over.isError).toBe(true);
    expect(over.text).toContain("overRoom: true");
    expect(await db.investmentFlow.count({ where: { userId: user.id } })).toBe(0);
    await callTool(token, "record_investment", { kind: "contribution", accountId: tfsa.id, amountCents: 60000, date: today, note: "monthly" });
    await callTool(token, "record_investment", { kind: "value", accountId: tfsa.id, amountCents: 61500, date: today });

    const transfers = await db.category.create({ data: { userId: user.id, name: "Transfers", kind: "TRANSFER" } });
    const deposit = await db.transaction.create({
      data: { userId: user.id, categoryId: transfers.id, accountId: tfsa.id, type: "TRANSFER", amountCents: -20000, date: dateFromYmd(today), title: "To TFSA" },
    });
    await callTool(token, "record_investment", { kind: "count_transfer", transactionId: deposit.id });

    const investments = JSON.parse((await callTool(token, "get_investments", {})).text);
    expect(investments.room).toMatchObject([{ accountType: "TFSA", year }]);
    expect(investments.room[0].entries).toEqual([expect.objectContaining({ year, roomCents: 100000 })]);
    expect(investments.activity.map((row: { kind: string; amountCents: number }) => [row.kind, row.amountCents]).sort()).toEqual([
      ["contribution", 20000],
      ["contribution", 60000],
      ["value", 61500],
    ]);
  });

  it("moves a rule in the order, suggests rules, renames a tag without merging, and brings back an insight", async () => {
    const { token, user, transaction } = await personWithConnection("Tim Hortons", "finance:read finance:write");
    const coffee = transaction.categoryId!;
    const ids: string[] = [];
    for (const text of ["SHELL", "ESSO", "PETRO"]) {
      ids.push(JSON.parse((await callTool(token, "add_rule", { texts: [text], categoryId: coffee })).text).rule.id);
    }
    await callTool(token, "update_rule", { ruleId: ids[2], position: 1 });
    await callTool(token, "update_rule", { ruleId: ids[0], position: 99 });
    const order = JSON.parse((await callTool(token, "get_rules", {})).text).rules.map((rule: { id: string }) => rule.id);
    expect(order).toEqual([ids[2], ids[1], ids[0]]);
    // Tim Hortons is always Coffee and no rule says so: a rule worth making.
    const suggested = JSON.parse((await callTool(token, "get_rules", { suggest: true })).text).suggestions;
    expect(suggested.suggestions).toEqual([{ title: "Tim Hortons", categoryId: coffee, categoryName: "Coffee" }]);

    await callTool(token, "update_transaction", { transactionId: transaction.id, tags: ["work", "travel"] });
    const tags = await db.tag.findMany({ where: { userId: user.id }, orderBy: { name: "asc" } });
    const merge = await callTool(token, "update_tag", { tagId: tags[0].id, name: "Work" });
    expect(merge.isError).toBe(true);
    expect(await db.tag.count({ where: { userId: user.id } })).toBe(2);
    await callTool(token, "update_tag", { tagId: tags[0].id, name: "Trips" });
    expect((await db.tag.findUniqueOrThrow({ where: { id: tags[0].id } })).name).toBe("Trips");

    await callTool(token, "dismiss_insight", { key: "habit:coffee", mode: "forever" });
    expect(await db.insightDismissal.count({ where: { userId: user.id } })).toBe(1);
    await callTool(token, "dismiss_insight", { key: "habit:coffee", mode: "restore" });
    expect(await db.insightDismissal.count({ where: { userId: user.id } })).toBe(0);
  });

  it("will not let a change reach another person's entry", async () => {
    const mine = await personWithConnection("Tim Hortons", "finance:read finance:write");
    const theirs = await personWithConnection("Their secret purchase");
    const attempt = await callTool(mine.token, "update_transaction", { transactionId: theirs.transaction.id, title: "Hijacked" });
    expect(attempt.isError).toBe(true);
    expect((await db.transaction.findUniqueOrThrow({ where: { id: theirs.transaction.id } })).title).toBe("Their secret purchase");

    const account = await db.account.create({ data: { userId: theirs.user.id, name: "Theirs", type: "CHEQUING" } });
    const rule = await db.recurringTransaction.create({
      data: {
        userId: theirs.user.id,
        accountId: account.id,
        categoryId: theirs.transaction.categoryId!,
        type: "EXPENSE",
        name: "Their rent",
        amountCents: 150000,
        cadence: "MONTHLY",
        nextExpectedDate: new Date(Date.UTC(2027, 0, 1)),
      },
    });
    for (const args of [{ ruleId: rule.id, amountCents: 1 }, { ruleId: rule.id, status: "paused" }]) {
      const ruleAttempt = await callTool(mine.token, "update_recurring_rule", args);
      expect(ruleAttempt).toEqual({ isError: true, text: "No recurring rule with that id." });
    }
    expect(await db.recurringTransaction.findUniqueOrThrow({ where: { id: rule.id } })).toMatchObject({ amountCents: 150000, enabled: true });
  });

  it("answers from the token owner's data and never another person's", async () => {
    const mine = await personWithConnection("Tim Hortons");
    const theirs = await personWithConnection("Their secret purchase");

    const search = await callTool(mine.token, "search_transactions", {});
    const found = JSON.parse(search.text);
    expect(found.transactions.map((t: { title: string }) => t.title)).toEqual(["Tim Hortons"]);
    expect(found.totals).toMatchObject({ count: 1, spentCents: 525 });

    const other = await callTool(mine.token, "get_transaction", { transactionId: theirs.transaction.id });
    expect(other).toEqual({ isError: true, text: "No entry with that id." });
    const own = await callTool(mine.token, "get_transaction", { transactionId: mine.transaction.id });
    expect(JSON.parse(own.text).transaction.title).toBe("Tim Hortons");
  });

  it("offers the ready-made prompts, filled in with what was asked", async () => {
    const { token } = await personWithConnection("Tim Hortons");
    const list = await (await rpc(token, "prompts/list")).json();
    expect(list.result.prompts.map((p: { name: string }) => p.name).sort()).toEqual(
      ["find_subscriptions_to_cancel", "monthly_check_in", "plan_next_month", "review_bank_queue"].sort(),
    );
    const got = await (await rpc(token, "prompts/get", { name: "monthly_check_in", arguments: { month: "2026-11" } })).json();
    const text: string = got.result.messages[0].content.text;
    expect(text).toContain("the month 2026-11");
    expect(text).toContain('get_reports with report "month" and month 2026-11');
    const bad = await (await rpc(token, "prompts/get", { name: "monthly_check_in", arguments: { month: "November" } })).json();
    expect(bad.error).toBeDefined();
  });

  it("draws a chart in the chat from the same numbers as text, with a view that loads nothing from outside", async () => {
    const { token } = await personWithConnection("Tim Hortons");
    const theirs = await personWithConnection("Their secret purchase");
    const list = await (await rpc(token, "tools/list")).json();
    const tool = list.result.tools.find((t: { name: string }) => t.name === "show_chart");
    expect(tool._meta).toEqual({ ui: { resourceUri: "ui://finance-tracker/chart.html" }, "ui/resourceUri": "ui://finance-tracker/chart.html" });
    expect(tool.annotations.readOnlyHint).toBe(true);

    const read = await (await rpc(token, "resources/read", { uri: tool._meta.ui.resourceUri })).json();
    const [view] = read.result.contents;
    expect(view.mimeType).toBe("text/html;profile=mcp-app");
    expect(view.text).toContain('request("ui/initialize"');
    // Self-contained: no script, style or font from anywhere, and the SVG namespace is the only URL.
    expect(view.text.match(/https?:\/\/[^"'\s)]+/g)).toEqual(["http://www.w3.org/2000/svg"]);
    expect(view.text).not.toMatch(/<(script|link|img)[^>]+(src|href)=/);
    expect(view._meta.ui.csp).toEqual({ connectDomains: [], resourceDomains: [] });

    const res = await rpc(token, "tools/call", { name: "show_chart", arguments: { chart: "spending_by_category", month: "2026-12" } });
    const result = (await res.json()).result;
    expect(result.structuredContent).toMatchObject({
      chart: "spending_by_category",
      currency: "CAD",
      headline: { label: "Spent", cents: 525 },
      plot: { form: "bars", rows: [{ label: "Coffee", cents: 525 }] },
    });
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);

    const none = await callTool(token, "show_chart", { chart: "budgets", month: "2026-12" });
    expect(none).toEqual({ isError: true, text: "Nothing to chart: no budgets are set for that period." });
    const category = await db.category.findFirstOrThrow({ where: { userId: theirs.user.id } });
    const stranger = await callTool(token, "show_chart", { chart: "trend", categoryId: category.id });
    expect(stranger).toEqual({ isError: true, text: "No category with that id." });
    // Read tools still answer as text alone.
    const plain = (await (await rpc(token, "tools/call", { name: "get_month_summary", arguments: {} })).json()).result;
    expect(plain.structuredContent).toBeUndefined();
  });

  it("lets Claude Code in with a personal access token given the connector, and no other token", async () => {
    const { user } = await personWithConnection("Tim Hortons");
    const personalToken = async (scopes: string, extra: { revokedAt?: Date } = {}) => {
      const raw = `ft_${randomBytes(32).toString("base64url")}`;
      const record = await db.personalAccessToken.create({
        data: { userId: user.id, name: "Claude Code", tokenHash: createHash("sha256").update(raw).digest("hex"), tokenPrefix: raw.slice(0, 10), scopes, ...extra },
      });
      return { raw, record };
    };

    const reader = await personalToken("mcp:read");
    const found = JSON.parse((await callTool(reader.raw, "search_transactions", {})).text);
    expect(found.transactions.map((t: { title: string }) => t.title)).toEqual(["Tim Hortons"]);
    const init = await (await rpc(reader.raw, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "claude-code", version: "1" } })).json();
    expect(init.result.instructions).toContain("Settings → Developer");
    // No Allow page to send it back to: the write tool answers with what to do instead.
    expect(await callTool(reader.raw, "add_transaction", { type: "expense", amountCents: 999, title: "Should not land" })).toEqual({
      isError: true,
      text: "This token can only read. To let Claude make changes, create a token that may also make changes under Settings → Developer.",
    });
    expect(await db.transaction.count({ where: { userId: user.id } })).toBe(1);

    const writer = await personalToken("mcp:write");
    const added = await callTool(writer.raw, "add_transaction", { type: "expense", amountCents: 1250, title: "Lunch", category: "Coffee" });
    expect(JSON.parse(added.text).transaction).toMatchObject({ title: "Lunch", needsReview: true });
    const audit = await db.auditLog.findFirstOrThrow({ where: { userId: user.id, action: "mcp_change" } });
    expect(JSON.parse(audit.metadataJson ?? "{}")).toMatchObject({ tool: "add_transaction", app: `personal access token ${writer.record.tokenPrefix}`, connectionId: writer.record.id });
    await expect.poll(async () => (await db.personalAccessToken.findUniqueOrThrow({ where: { id: writer.record.id } })).lastUsedAt).not.toBeNull();

    // A token made for scripts is refused here, and a revoked one is unknown.
    const script = await personalToken("budgets:read,transactions:read,transactions:write,accounts:read");
    expect((await rpc(script.raw, "tools/list")).status).toBe(403);
    const revoked = await personalToken("mcp:write", { revokedAt: new Date() });
    expect((await rpc(revoked.raw, "tools/list")).status).toBe(401);
    // And the connector scopes open no /api/v1 route.
    const { authenticateApiToken } = await import("@/lib/api-token");
    const v1 = new Request(`${ORIGIN}/api/v1/transactions`, { headers: { authorization: `Bearer ${writer.raw}` } });
    expect((await authenticateApiToken(v1, "transactions:write", db)).status).toBe("forbidden");
  });

  it("hands a bad argument back to the model as a tool error", async () => {
    const { token } = await personWithConnection("Tim Hortons");
    const bad = await callTool(token, "get_budgets", { month: "2026-12", range: "custom" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("custom range");
  });
});

describe("AI activity log", () => {
  it("logs every call: a read's row counts but not its answer, a change's old and new values, a refusal, and only for its owner", async () => {
    const { token, user, transaction, connection } = await personWithConnection("Tim Hortons", "finance:read finance:write");
    const other = await personWithConnection("Someone else's");
    await callTool(other.token, "search_transactions", {});

    await callTool(token, "search_transactions", { query: "Tim" });
    await callTool(token, "update_transaction", { transactionId: transaction.id, amountCents: 650, note: "large" });
    await db.mcpConnection.update({ where: { id: connection.id }, data: { scopes: "finance:read" } });
    const reader = { user, connectionId: connection.id, app: "claude.ai", appLabel: "Claude (claude.ai)", scopes: ["finance:read"], headers: new Headers() };
    await mcp.runTool(mcp.ALL_TOOLS.find((t) => t.name === "add_transaction")!, reader, { type: "expense", amountCents: 100, title: "No" });

    const { loadMcpActivity } = await import("./activity-data");
    const page = await loadMcpActivity(db, user.id);
    expect(page.entries.map((e) => [e.tool, e.writes, e.ok])).toEqual([
      ["add_transaction", true, false],
      ["update_transaction", true, true],
      ["search_transactions", false, true],
    ]);
    const [refused, changed, read] = page.entries;
    expect(refused.error).toContain("can only read");
    expect(changed).toMatchObject({
      app: "Claude (claude.ai)",
      title: "Change an entry",
      args: { transactionId: transaction.id, amountCents: 650, note: "large" },
      changes: [
        { field: "amountCents", before: 525, after: 650 },
        { field: "note", before: null, after: "large" },
      ],
      targets: [{ type: "transaction", id: transaction.id, label: "Tim Hortons" }],
    });
    expect(read.counts).toEqual({ transactions: 1 });
    const stored = await db.mcpToolCall.findFirstOrThrow({ where: { id: read.id } });
    expect(JSON.stringify(stored)).not.toContain("Tim Hortons");

    expect((await loadMcpActivity(db, user.id, { changesOnly: true })).entries).toHaveLength(2);
    expect((await loadMcpActivity(db, user.id, { appId: other.connection.id })).entries).toEqual([]);
    const firstPage = await loadMcpActivity(db, user.id, { limit: 2 });
    expect((await loadMcpActivity(db, user.id, { limit: 2, before: firstPage.nextCursor })).entries.map((e) => e.tool)).toEqual(["search_transactions"]);

    // Cut off, the app's log stays, named as it was.
    await db.mcpConnection.delete({ where: { id: connection.id } });
    const after = await loadMcpActivity(db, user.id);
    expect(after.entries).toHaveLength(3);
    expect(after.apps).toEqual([{ id: connection.id, label: "Claude (claude.ai)", kind: "connection", connected: false }]);
  });
});

describe("runTool", () => {
  it("refuses a write tool for a read-only connection even if nothing in front of it did", async () => {
    const { user, connection } = await personWithConnection("Tim Hortons");
    const tool = mcp.ALL_TOOLS.find((t) => t.name === "add_transaction")!;
    const principal = { user, connectionId: connection.id, app: "claude.ai", scopes: ["finance:read"], headers: new Headers() };
    const result = await mcp.runTool(tool, principal, { type: "expense", amountCents: 100, title: "No" });
    expect(result.isError).toBe(true);
    expect(await db.transaction.count({ where: { userId: user.id } })).toBe(1);
  });
});

describe("PROMPTS", () => {
  it("only name tools the server has", async () => {
    const { PROMPTS } = await import("./prompts");
    const tools = new Set(mcp.ALL_TOOLS.map((tool) => tool.name));
    const named = PROMPTS.flatMap((prompt) => prompt.text({}).match(/\b[a-z]+_[a-z_]+\b/g) ?? []);
    expect(named.length).toBeGreaterThan(10);
    expect(named.filter((name) => !tools.has(name))).toEqual([]);
  });
});

describe("capRows", () => {
  it("cuts long lists and says which and how long, leaving short ones whole", () => {
    const { value, truncated } = mcp.capRows({ rows: Array.from({ length: 150 }, (_, i) => i), few: [1, 2] }, 100);
    expect((value as { rows: number[] }).rows).toHaveLength(100);
    expect((value as { few: number[] }).few).toEqual([1, 2]);
    expect(truncated).toEqual(["rows: first 100 of 150"]);
  });
});
