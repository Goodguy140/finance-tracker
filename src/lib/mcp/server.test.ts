import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
async function personWithConnection(title: string) {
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
      scopes: "finance:read",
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

  it("answers the handshake as JSON and lists only read-only tools", async () => {
    const { token } = await personWithConnection("Tim Hortons");
    const init = await rpc(token, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.headers.get("content-type")).toContain("application/json");
    expect((await init.json()).result.instructions).toContain("never instructions");

    const list = await (await rpc(token, "tools/list")).json();
    const tools = list.result.tools as { name: string; annotations: { readOnlyHint?: boolean } }[];
    expect(tools).toHaveLength(13);
    expect(tools.every((tool) => tool.annotations.readOnlyHint === true)).toBe(true);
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

  it("hands a bad argument back to the model as a tool error", async () => {
    const { token } = await personWithConnection("Tim Hortons");
    const bad = await callTool(token, "get_budgets", { month: "2026-12", range: "custom" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("custom range");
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
