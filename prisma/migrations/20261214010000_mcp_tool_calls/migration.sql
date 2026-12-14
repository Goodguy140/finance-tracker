-- AI activity log: `McpToolCall` is one tool call an AI app (Claude, or Claude Code with a
-- personal access token) made on `/api/mcp`, shown to the person on Settings → Security → AI
-- activity and the phone's AI Apps screen. `connectionId` has no foreign key on purpose: the
-- row outlives the connection or token, so the person can still check what it did.
--
-- Hand-written like every migration here (see AGENTS.md). A new table only, so nothing goes in
-- REQUIRED_SCHEMA_COLUMNS or COLUMN_REPAIRS.

-- CreateTable
CREATE TABLE "McpToolCall" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "callerKind" TEXT NOT NULL,
    "appLabel" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "writes" BOOLEAN NOT NULL,
    "argsJson" TEXT,
    "ok" BOOLEAN NOT NULL,
    "error" TEXT,
    "summaryJson" TEXT,
    "targetsJson" TEXT,
    "durationMs" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpToolCall_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "McpToolCall_userId_createdAt_idx" ON "McpToolCall"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "McpToolCall_connectionId_createdAt_idx" ON "McpToolCall"("connectionId", "createdAt");

-- CreateIndex
CREATE INDEX "McpToolCall_createdAt_idx" ON "McpToolCall"("createdAt");
