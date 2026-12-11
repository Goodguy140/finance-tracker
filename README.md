# Finance Tracker

This is vibe coded

Self-hosted personal finance app. Next.js, SQLite and Prisma, shipped as a single Docker image.

Project site: https://goodguy140.github.io/finance-tracker/ (source in [`site/`](site/)).

## Features

- **Expense and income log** with categories, month / year-to-date / lifetime views, and CSV import
- **Categories** you can add, rename, merge and delete, each with its own monthly budget
- **Budgets** per category, with optional rollover of what is left (or overspent) into the next month and email alerts as a month approaches its limit
- **Recurring rules** for bills and salary, posted by hand or automatically
- **Upcoming bills** forecast for the next 30, 60 or 90 days
- **Transfers** between accounts, kept out of income and spending
- **Tags** that cut across categories, added by hand or by transaction rules, with a dashboard filter
- **Money owed to you**: mark part of an expense as owed by someone, keep it out of your spending, and track it until paid back
- **Investments** with TFSA, RRSP and FHSA contribution room tracking
- **Savings goals** with a target and optional date, following a savings account's balance or an amount you record, with what each needs a month
- **Bank sync** through Plaid; synced transactions wait in a review queue and are never posted on their own; you choose which of your categories each Plaid category is suggested as
- **Multi-user** with roles, Google or Authentik SSO, passkeys, and an admin audit log
- **Backup and restore** of each user's data, plus an API with personal access tokens (read your data, add expenses and income) and signed webhooks
- **Connect Claude** as a custom connector so it can answer questions about your finances and, if you allow it, add and tidy entries (off until a server admin turns it on; see below)

## Quick start

Requires Node.js 22.

```bash
npm ci
npm run db:deploy   # create or update prisma/dev.db
npm run dev         # http://localhost:3000
```

The first account to sign up becomes the server admin. Development needs no environment variables.

## Production

Build the image from the `Dockerfile`, expose port `3000`, and mount persistent storage at `/data`
(the database lives at `/data/app.db`). Migrations run automatically on every container start.
`GET /api/health` returns 200 once the app is up.

### Required environment

| Variable | Purpose |
|----------|---------|
| `NEXTAUTH_URL` | Public URL users visit, e.g. `https://finance.example.com`. Passkeys are bound to this hostname. |
| `NEXTAUTH_SECRET` | Session signing secret: `openssl rand -base64 48` |
| `SERVER_SETTINGS_ENCRYPTION_KEY` | At least 32 characters. Encrypts SSO and Plaid credentials stored in the database; changing it means re-entering them and relinking banks. |
| `AUTH_TRUST_HOST` | Set to `true` when running behind a reverse proxy. |

### Optional environment

Most of these can also be set under **Settings → Server admin**; a value set in the environment wins.

| Variable | Purpose |
|----------|---------|
| `INITIAL_ADMIN_EMAIL` | Only this email becomes admin, when it signs up while there is no admin yet. |
| `ALLOW_PUBLIC_SIGNUP` | `true` or `false`. Signup is closed by default in production. |
| `DISABLE_PASSWORD_LOGIN` | `false` re-enables password sign-in if SSO breaks. |
| `LOGIN_MAX_PER_IP` | Raise if many users share one IP (default 30 attempts per 15 minutes). |
| `APPLE_APP_ID` | Only on the server an iPhone app build is made for: its Team ID and bundle id, e.g. `ABCDE12345.com.example.finances`. Serves Apple's app-site association file so the app can offer Face ID sign-in with this server's passkeys and connect banks itself; add `https://<this server>/plaid/oauth` to the Plaid dashboard's Allowed redirect URIs for banks that sign in on their own site or app (see `mobile/README.md`). |
| `TRUSTED_PROXY_HOPS` | Number of reverse proxies in front of the app that append to `X-Forwarded-For` (default 1). Set to 2 for, say, Cloudflare in front of nginx. Per-IP rate limits and the audit log use the address the outermost one saw. |
| `MCP_CONNECTORS`, `MCP_ALLOWED_CLIENT_HOSTS` | Let Claude connect to read a person's finances (off by default; also under Admin → Integrations → AI apps). The hosts whose apps may connect, comma-separated, default `claude.ai`. |
| `AUTHENTIK_ISSUER`, `AUTHENTIK_CLIENT_ID`, `AUTHENTIK_CLIENT_SECRET`, `AUTHENTIK_ENABLED` | Authentik SSO. Redirect URI is `<NEXTAUTH_URL>/api/auth/callback/authentik`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Email: password reset, budget alerts, the weekly or monthly digest, bill reminders and large-charge alerts. |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` | Plaid credentials (both must be set); `PLAID_ENV` is `sandbox` (default) or `production`. |
| `PLAID_SYNC_SCHEDULER`, `PLAID_SYNC_INTERVAL_MINUTES` | Turn off the background bank sync, or change its interval (default 60, minimum 15). |
| `PLAID_WEBHOOK_URL` | Public `https` webhook URL. Defaults to `<NEXTAUTH_URL>/api/plaid/webhook`. |
| `RECURRING_AUTO_POST_SCHEDULER` | `false` turns off the hourly posting of automatic recurring rules. |
| `EMAIL_DIGEST_SCHEDULER` | `false` turns off the hourly sweep. That one tick sends the email digests, bill reminders and large-charge alerts users opt into (needs SMTP), and also retries webhook deliveries and sends `bill.due` webhooks, so those stop too. |
| `DATABASE_BACKUPS`, `BACKUP_KEEP_DAYS`, `BACKUP_HOUR`, `BACKUP_DIR` | Daily database copies, on by default (also set under Admin → Operations): `false` turns them off; days of daily copies kept (default 14, plus the newest of each of the last 6 months); hour in server time (default 3); folder (default `backups` beside the database, `/data/backups` in the image). |
| `AUDIT_LOG_RETENTION_DAYS` | How long audit rows are kept (default 365). |
| `DATABASE_URL` | Where the SQLite database lives (default `file:/data/app.db` in the image). Migrations, the start-up schema repair and the app all use the same default. |

### Connect Claude

The server includes a remote MCP connector, so Claude (on the web, desktop and phone apps, and
Claude Code) can read a person's own finances when they allow it, and make changes one at a
time if they also tick "Also let it make changes": add and edit entries, add, link or ignore
bank rows in the review queue, post or skip bills and add or change recurring ones, add or
change rules, categories, budgets and accounts, record a balance, add to a savings goal,
dismiss an insight, or close a month. What it adds or books from the bank waits in Needs
review. It can never delete or merge anything. In Claude on the web, desktop and phone it can
also draw charts in the chat (spending by category or against the expected pace, budgets, income
and spending, net worth, a category's or payee's trend). The connector also offers four
ready-made prompts in Claude's + menu: Monthly check-in, Find subscriptions I could cancel, Go
through my bank queue, and Plan next month's budget.

1. A server admin turns on **Settings → Server admin → Integrations → AI apps** (or sets
   `MCP_CONNECTORS=true`). That card shows the connector address, `<NEXTAUTH_URL>/api/mcp`.
2. Each person adds a custom connector in Claude (Customize → Connectors → Add custom connector)
   with that address, then signs in and allows it on this server's Allow page. In Claude, set
   the write tools to ask before running if you want to approve each change. Claude Code:
   `claude mcp add --transport http finance <NEXTAUTH_URL>/api/mcp`, then `/mcp` to sign in. Or,
   to skip signing in, create a personal access token under **Settings → Developer** with "Let
   Claude Code read your finances" (or "read and make changes"); the page shows the command
   with the token in it.
3. Connections are listed, and can be disconnected, under **Settings → Security → Connected AI apps**.

Claude's servers call from `160.79.104.0/21`. If a firewall or Cloudflare bot protection sits in
front of the app, let that range reach `/api/mcp`, `/api/oauth/token` and `/.well-known/`.

## Development

```bash
npm run lint
npm run typecheck
npm test            # unit tests
npm run test:e2e    # Playwright; uses .data/e2e.db (or E2E_DATABASE_URL inside .data/), never DATABASE_URL
```

Contributor notes on migrations, tests and the Plaid integration are in [AGENTS.md](AGENTS.md).
Operator policies live in [docs/](docs/): [access control](docs/access-control.md) and
[data retention](docs/data-retention.md).
