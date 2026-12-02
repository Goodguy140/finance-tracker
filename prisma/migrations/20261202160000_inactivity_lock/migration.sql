-- The website's inactivity lock: one settings row per user who turned it on (Settings → Security).
--
-- Hand-written like every migration here (see AGENTS.md). A new table only, so nothing goes
-- in REQUIRED_SCHEMA_COLUMNS or COLUMN_REPAIRS.

-- CreateTable
CREATE TABLE "InactivityLockSetting" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "minutes" INTEGER NOT NULL,
    "warningSeconds" INTEGER NOT NULL DEFAULT 60,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "InactivityLockSetting_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
