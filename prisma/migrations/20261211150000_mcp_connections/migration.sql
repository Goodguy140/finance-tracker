-- AI connector sign-in (MCP): `McpConnection` is an AI app (Claude) a user allowed in, with the
-- SHA-256 of its access and refresh tokens; `McpAuthCode` the one-time PKCE code
-- `/oauth/authorize` hands it to exchange for them.
--
-- Hand-written like every migration here (see AGENTS.md). New tables only, so nothing goes in
-- REQUIRED_SCHEMA_COLUMNS or COLUMN_REPAIRS.

-- CreateTable
CREATE TABLE "McpConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientHost" TEXT NOT NULL,
    "clientName" TEXT,
    "redirectUri" TEXT NOT NULL,
    "scopes" TEXT NOT NULL,
    "accessTokenHash" TEXT,
    "accessTokenExpiresAt" DATETIME,
    "refreshTokenHash" TEXT NOT NULL,
    "previousRefreshTokenHash" TEXT,
    "refreshedAt" DATETIME,
    "tokenVersion" INTEGER NOT NULL,
    "lastUsedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "McpAuthCode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientHost" TEXT NOT NULL,
    "clientName" TEXT,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "scopes" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "McpAuthCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "McpConnection_accessTokenHash_key" ON "McpConnection"("accessTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "McpConnection_refreshTokenHash_key" ON "McpConnection"("refreshTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "McpConnection_previousRefreshTokenHash_key" ON "McpConnection"("previousRefreshTokenHash");

-- CreateIndex
CREATE INDEX "McpConnection_userId_idx" ON "McpConnection"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "McpAuthCode_codeHash_key" ON "McpAuthCode"("codeHash");

-- CreateIndex
CREATE INDEX "McpAuthCode_userId_idx" ON "McpAuthCode"("userId");

