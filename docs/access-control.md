# Access control policy

How access to this deployment is granted, proven, reviewed, and removed. It describes what
the application actually enforces — every control below is in code, not aspiration — so it
can be handed to a security questionnaire as-is.

Operational setup lives in the [README](../README.md); this document covers policy.

## Roles

There are exactly two, on `User.role`:

| Role | May do |
|------|--------|
| `USER` | See and change only their own financial data. Every query is scoped by `userId`. Manages their own passkeys, API tokens, and linked SSO providers. |
| `SERVER_ADMIN` | Everything a `USER` can, plus: manage all accounts (role, suspend, sign out, delete), configure OAuth and sign-in methods, read and export the audit log, export a full database backup, and see server health. |

There is no per-resource sharing and no third role. An admin's elevated rights are
server-administration rights; they do **not** grant access to another user's transactions.

**How `SERVER_ADMIN` is granted.** The first account created on a fresh deployment becomes
`SERVER_ADMIN` automatically. Set `INITIAL_ADMIN_EMAIL` before first launch to pin that to a
specific address: that address becomes `SERVER_ADMIN` when it signs up, as long as the
deployment has no admin yet, even if other accounts were created before it. Every other
signup becomes `USER`. Afterwards, only an existing admin can promote someone, from
**Settings → Server admin → Users**.

Public signup is closed by default in production and open in development. An admin can open
it under **Settings → Server admin → Authentication**; `ALLOW_PUBLIC_SIGNUP` overrides that
switch either way. While it is open, anyone who can load the page can create an account.

## Authentication

Three ways in, all of which may be active at once:

- **Password** — bcrypt, cost 12. Rate limited to 10 attempts per address and 30 per client
  IP per 15 minutes (`LOGIN_MAX_PER_IP` raises the second for shared-NAT deployments). The
  client IP is the `X-Forwarded-For` entry added by the last of `TRUSTED_PROXY_HOPS` reverse
  proxies (default 1), so it cannot be chosen by the client. The per-IP limit is only as good
  as that setting: if the app can be reached without going through the proxy, a client can
  send any address it likes, and the per-address limit is what still holds.
- **Passkey (WebAuthn)** — user verification required. Works as a passwordless first factor.
- **SSO** — Google and/or Authentik via OIDC. An SSO identity is never auto-linked to an
  existing account by matching email address; linking requires a signed intent started from
  Settings by someone already signed in.

### Multi-factor

**The second factor is a passkey or an authenticator app (TOTP).** Once an account has either,
*every* subsequent sign-in — password or SSO — stops at the `/mfa` wall until a passkey is
asserted or a six-digit code is entered. There is no opt-out per session.

Enrolment is per-user and self-service, under **Settings → Security**. Adding the first factor
needs the password (or, SSO-only, a sign-in in the last five minutes); adding another needs a
step-up with the one already there. An authenticator app is confirmed by its first code before
it counts. Its secret is stored encrypted (`SERVER_SETTINGS_ENCRYPTION_KEY`), and each code's
30-second step is recorded so a code cannot be used twice. Recovery codes are issued with the
first factor, shown once, and stored only as hashes; each is single-use.

**Step-up.** Linking anything external — an SSO provider, a new personal access token —
requires a passkey assertion or authenticator code from the last five minutes, not merely a valid session. This is
what stops a stolen session cookie from being turned into permanent access.

**Confirm it's you.** Actions that destroy data or change who can get in also need a recent
confirmation (`requireRecentIdentity`, `src/lib/recent-identity.ts`): deleting the account,
clearing or restoring its data, and the admin controls for roles, suspensions, deleting users,
sign-in providers, password login, public sign-up, Plaid credentials, Apple's push key and AI apps; making a calendar
feed link or adding a webhook; letting a connected AI app make changes; and turning the inactivity lock off or
making it longer. An account with a
passkey or authenticator app confirms with it; one without re-enters its password; an SSO-only account must have
signed in within the last five minutes. One confirmation covers five minutes.

**Inactivity lock.** Each user can have the website sign out after a set time with no input
(Settings → Security). The open page warns first and signs out on time, but the server enforces
it too: `resolveSession` treats a login idle past the limit (plus a minute for late reports) as
stale, using the activity the page reports in a signed cookie bound to that login. A copied
cookie or a page whose script was stopped is still refused once the time is up.

**Break-glass.** A user who has lost every passkey, their authenticator app and their recovery codes is recovered by an
operator with shell access to the deployment:

```bash
node scripts/reset-mfa.cjs user@example.com
```

This strips that account's passkeys, authenticator app and recovery codes and signs it out everywhere. It
requires shell access deliberately — there is no in-app path, because an in-app path would be
a way around the second factor.

### Single sign-on only

Password sign-in can be turned off entirely at **Settings → Server admin → Authentication**,
leaving SSO and passkeys. The credentials provider is then not registered at all, and signup
and password reset refuse.

Enabling it is refused unless an OAuth provider is enabled **and** the acting admin has
already linked their own account to one. If SSO later breaks and no admin can sign in, set
`DISABLE_PASSWORD_LOGIN=false` in the environment and restart: the environment overrides the
stored setting, so recovery never requires editing the database.

## Non-human access

External integrations authenticate with personal access tokens (`Authorization: Bearer ft_…`).

- Created per-user under **Settings → Developer**, and only after a step-up (a passkey or authenticator code).
- 256 bits of entropy; only a SHA-256 hash is stored. The raw value is shown exactly once.
- **Scoped** — chosen when the token is made, and a token carries no rights beyond them:
  `budgets:read` (`GET /api/v1/budgets`), `transactions:read` (`GET /api/v1/transactions`,
  `GET /api/v1/transactions/:id`),
  `transactions:write` (`POST /api/v1/transactions`: an expense, income or transfer between two
  of the user's open accounts; an expense or income that a "Mark as transfer" rule matches is
  booked as a transfer, as a statement import books it; a token's adds wait in Needs review;
  an `Idempotency-Key` header makes a retry answer with the entry already made, keys kept a week
  in `ApiIdempotencyKey`) and
  `accounts:read` (`GET /api/v1/accounts`, `GET /api/v1/categories`, `GET /api/v1/tags`). Writes are audit-logged
  per entry (`api_transaction_created`). `mcp:read` and `mcp:write` open no `/api/v1` route:
  they let the token reach the AI connector, `/api/mcp`, for Claude Code (see below).
- **Expiring** — 30, 90, or 365 days, or never. Default 90.
- Revocable at any time; revocation takes effect on the next request.
- Rate limited to 60 requests per minute per token, per endpoint.
- Not CORS-enabled, so they cannot be used from a browser.

**Rotation.** Rotate any token older than a year, and immediately on suspicion. Create the
replacement, move the integration over, then revoke the old one — `lastUsedAt` in the token
list confirms nothing is still using it.

Tokens of a suspended user are rejected, so suspension covers machine access too.

**Phone app.** The phone app signs in through the website, never with a password of its own
(`src/lib/app-devices.ts`, OAuth 2.0 for native apps with PKCE). It opens `/app/authorize` in the
system sign-in sheet; that page is an ordinary signed-in page, so password, passkey,
authenticator code, SSO and the `/mfa` wall all apply. **Allow** needs "Confirm it's you"
(`approveAppSignInAction`) and hands the app a one-time code through `financetracker://signed-in`
only. `POST /api/v1/app/token` trades the code and its PKCE verifier (S256 only) for a device
token (`Authorization: Bearer ftd_…`).

On the app's home server (`APPLE_APP_ID` set) the app can also sign in with Face ID and a passkey,
without the sheet (`src/lib/app-passkey-sign-in.ts`). `POST /api/v1/app/passkey/options` hands out
a single-use `signin` challenge and `POST /api/v1/app/passkey/token` checks the assertion exactly
as the login page's passkey provider does: the same challenge rows, user verification required,
the origin and RP ID from `NEXTAUTH_URL`, suspended accounts refused, both rate limited per IP
under the login page's keys. A passkey is both factors, so there is no `/mfa` wall after it, and no
Allow page: the person started it in the app on their own phone and passed Face ID. iOS offers
the domain's passkeys to the app only because the server's
`/.well-known/apple-app-site-association` names it (served only with `APPLE_APP_ID`; 404
otherwise). Audit: `mfa_verified` (`method: "passkey-signin"`, `via: "app"`) and
`app_device_signed_in` (`method: "passkey"`).

- The code lives for one minute, is stored as a hash, and works once: it is deleted on the
  first try whether or not the verifier matches.
- A device token is 256 random bits, stored as a SHA-256 hash in `AppDevice`, and reaches every
  `/api/v1` route plus `app`, which personal access tokens cannot be given: `GET /api/v1/me`,
  `GET /api/v1/summary`, `GET /api/v1/spending` (the dashboard's two spending charts, read only),
  `GET /api/v1/quick-add` (a preview, writes nothing), receipts (adding,
  viewing and removing one at a time: `POST /api/v1/transactions/:id/attachments`,
  `GET`/`DELETE /api/v1/attachments/:id`, with the website's size, type and quota checks; personal
  access tokens never see receipts), and editing or deleting one entry at a time (`PATCH`/`DELETE
  /api/v1/transactions/:id`; a deleted entry is kept 15 minutes for `POST /api/v1/undo/:undoId`,
  as on the website), recurring bills (`GET /api/v1/recurring`, posting or skipping the occurrence
  a rule waits on with `POST /api/v1/recurring/:id/post` and `/skip`, as the website's Post and Skip
  do), insights and the financial score (`GET /api/v1/insights`, `GET /api/v1/score`, and hiding or
  putting back one insight with `POST /api/v1/insights/dismiss` and `/restore`, as the website's
  Snooze, Dismiss and Restore do), accounts (`GET /api/v1/net-worth`, and one account's page with
  its register at `GET /api/v1/accounts/:id`, read only), and the bank review queue (`GET /api/v1/review-queue`, deciding rows with
  `POST /api/v1/review-queue/:id`, `/pair`, `/bulk`, `/revisions/:id`, the same decisions as the
  website's queue buttons, which need no step-up there either; `POST /api/v1/banks/refresh` checks
  the person's banks as the log's refresh icon does), bank connections (`GET /api/v1/banks`, and
  choosing the app account a bank account fills with `PUT /api/v1/banks/accounts/:id`, and syncing
  one bank now with `POST /api/v1/banks/:id/sync`, neither of which needs a step-up on the website
  either; connecting and fixing banks are below; unlinking stays on the
  website), and the phone's own alert registration (`GET`/`PUT`/`DELETE
  /api/v1/app/device/push`: its Apple push token and which alerts it wants; device tokens only, so a
  personal access token gets 403). Adds, edits, deletes and undos are audit-logged (`api_transaction_created`
  with `via: "app"`, `api_transaction_updated`, `_deleted`, `_restored`, and `api_recurring_posted`
  and `_skipped`), as are rows added or
  linked from the queue (`plaid_transactions_committed` with `via: "app"`); the phone's adds skip
  Needs review, since the person typed them. Nothing on `/api/v1` clears or restores data in bulk, changes
  sign-in (apart from adding a passkey, below, behind a fresh second factor), or reaches admin controls.
- Connecting a bank, or fixing one (signing in again, renewing access, sharing new accounts),
  needs Face ID, as the website asks "Confirm it's you" before Plaid Link (`requireFreshMfa`): a
  bank connection is a standing credential to someone's account, so a stolen device token alone
  must not be able to make one. The phone gets a single-use `authenticate` challenge for the
  signed-in user (`POST /api/v1/app/step-up/options`), signs it with a passkey behind Face ID, and
  sends the assertion with `POST /api/v1/banks/link`, which checks it as the website's step-up does
  (`verifyAuthentication`, the user's own passkey) before minting a Link token. That starts an
  `AppBankLink` row allowing one finish (`POST /api/v1/banks/link/:id/complete`), from the same
  phone, within 30 minutes; finishing uses it up first. What Link returns goes through the
  website's `linkBank` and `completeUpdate`, so the billing refusals are the same. Device tokens
  only (`authorizeAppDevice`): a personal access token gets 403. Only the app's home server
  (`APPLE_APP_ID`) gives Link a redirect address, `https://<server>/plaid/oauth`, a static page
  outside the session gate that the app-site association hands to the app. Audit: `mfa_verified`
  (`method: "passkey"`, `via: "app"`, `for: "bank-link"`), `plaid_link_started`,
  `plaid_item_linked` or `plaid_item_update_completed`, and `plaid_account_mapped`, each with
  `via: "app"`. `src/lib/app-bank-link.ts`.
- Adding a passkey (`POST /api/v1/app/passkeys/options`, then `POST /api/v1/app/passkeys`) needs
  what the website's `proveEnrollment` asks for when the account already has a second factor: a
  fresh use of one. With a passkey, that is Face ID with it (a single-use `authenticate`
  challenge, checked by `verifyAuthentication`); with only an authenticator app, a code from it
  (`verifyTotpForUser`, which refuses a code used before, limited to 10 tries in 15 minutes per
  user). An account with neither is refused (403): its first factor is added on the website, which
  asks for the password and shows the recovery codes, and the phone never handles a password.
  Only after the proof does the server hand out a single-use `register` challenge for that user;
  the passkey is then checked by the website's `verifyRegistration` (user verification required,
  origin and RP ID from `NEXTAUTH_URL`). Device tokens only. Audit: `passkey_registered`
  (`from: "app"`). `src/lib/app-passkeys.ts`.
- It ends when the phone signs out (`POST /api/v1/app/revoke`), when the person signs it out
  under **Settings → Security → Signed-in apps**, after 90 days unused, and on anything that
  bumps `User.tokenVersion` (password change or reset, suspension, `reset-mfa.cjs`). A
  suspended user's devices are refused outright.
- Alerts reach a phone by Apple push only while its sign-in works (`isAppDeviceLive`); signing
  it out deletes its push token, and a token another sign-in still held moves to the new one, so
  one person's alerts never reach a phone someone else has since signed in on. Apple's `.p8` key
  is set under Settings → Server admin → Integrations behind "Confirm it's you", kept encrypted
  and never shown again (`apns_settings_updated`, `apns_settings_removed` in the audit log). A phone
  can ask for alerts without amounts, which iOS shows on the lock screen.
- On the phone the token sits in the Keychain (this device only, readable while the phone is
  unlocked). The person can also require Face ID to open the app (Settings → Security), which
  locks it again after 5 minutes in the background; this is on the phone only and the server
  does not know about it.
- At most 10 phones per account. Sign-ins and sign-outs are audit-logged
  (`app_device_signed_in`, `app_device_signed_out`); the app's reads are not, as the website's
  are not. Rate limits are the same as for tokens; the code exchange allows 20 tries a minute
  per address.
- `GET /api/v1/server` is public and names only the sign-in endpoints, so the app can check
  an address before opening the sign-in sheet.

**Calendar feed.** A user can make one private calendar link (**Settings → Notifications**)
that calendar apps fetch without a session: `GET /api/calendar/<secret>.ics`, read-only, and
listing only recurring rules (names, amounts, dates, account names, notes) and decide-by dates.
The secret is 256 random bits, stored only as a SHA-256 hash and shown once; making it needs
"Confirm it's you"; it is rate limited to 30 fetches a minute; a new link replaces the old one,
turning it off deletes it, and a suspended user's link returns 404.

**Webhooks.** A user can add outbound webhooks (**Settings → Developer**): signed POSTs of the
events they pick, sent by the server to an address they type. Adding one needs "Confirm it's
you", since a webhook keeps sending entries after "sign out everywhere". Where it may point is
checked when it is saved and again before every delivery (`src/lib/webhook-address.ts`), after
resolving the name: public addresses over https only; addresses on the local network (10/8,
172.16/12, 192.168/16, 100.64/10, fc00::/7) over http or https, for server admins only, so
Home Assistant on the LAN works while other accounts cannot make the server probe it; never
loopback, link-local (cloud metadata) or multicast. Redirects are not followed. "Send test" is
limited to 10 per 10 minutes. A suspended user's webhooks queue, retry and send nothing.

**AI apps (MCP connector).** Claude can be connected to an account so it can read the
person's finances and, if they allow it, make small changes (`src/lib/mcp/`). It is **off by default**: a server admin turns it on under
**Settings → Server admin → Integrations → AI apps** (or `MCP_CONNECTORS=true`), behind
"Confirm it's you", and turning it off ends every connection at once (`endAllMcpConnections`).
The server is its own OAuth 2.1 authorization server; there is no shared secret and no client
registration.

- Only known clients. An app names itself by a client ID that is an `https` address of a
  metadata document (Client ID Metadata Documents); the host must be in the allowlist,
  `claude.ai` by default (`MCP_ALLOWED_CLIENT_HOSTS` replaces it). The document is fetched
  (5 s, 16 KB, no redirects, cached 5 minutes), with a pinned copy of Claude's own two
  documents as a fallback. The app may only return to an address the document lists:
  an exact `https` match on the app's own host, or a loopback address for Claude Code, whose
  port may differ. Anything else is refused on the page and nothing is sent back.
- `/oauth/authorize` is an ordinary signed-in page, so every sign-in rule and the `/mfa` wall
  apply. It names the app and where it will return, lists what the app can and can't see, offers
  "Also let it make changes" (ticked only when the app asked), and **Allow** needs "Confirm
  it's you". PKCE (S256) is required, the code lasts one minute and
  works once, and every redirect carries `iss`.
- Tokens are 256 random bits stored as SHA-256 hashes in `McpConnection`: an `ftm_` access
  token for one hour and an `ftmr_` refresh token that rotates on every use. A refresh token
  used again more than a minute after it was replaced is treated as stolen and ends the
  connection (`mcp_refresh_token_reused` in the audit log); within that minute it is a race and
  only refused.
- Two scopes: `finance:read`, and `finance:write`, which always comes with read and which the
  token gets only when the person ticked the box, whatever the app asked for (Settings shows
  "Read only" or "Read and change"). The token endpoint (`POST /api/oauth/token`) is outside
  the session gate and limited to 30 requests a minute per address.
- A connection ends when the person disconnects it under **Settings → Security → Connected AI
  apps**, after 30 days unused, on anything that bumps `User.tokenVersion` (password change or
  reset, suspension, `reset-mfa.cjs`), and when the admin switch goes off. At most 10 per
  account; reconnecting Claude on the web replaces its earlier connection. Connecting and
  disconnecting are audit-logged (`mcp_connected`, `mcp_disconnected`).
- The same list offers **Stop changes**, which drops `finance:write` from the connection at once
  (the scopes are read from the row on every call), and **Allow changes**, which adds it back and,
  since it gives an app outside the account more, needs "Confirm it's you" as Allow does
  (`setMcpConnectionChanges` in `src/lib/mcp/manage.ts`, audit `mcp_access_changed`).
- **From the phone app** (Settings → AI Apps; `/api/v1/app/ai`, device tokens only, so a
  personal access token gets 403): the same list with Disconnect and the changes switch, Claude
  Code tokens (personal access tokens with `mcp:read`, plus `mcp:write` when they may make
  changes) to make and revoke, and for a server admin the AI apps switch. Taking access away
  asks for nothing more. Allow changes, a new token and the admin switch either way carry a fresh
  proof in the request, checked by the server before anything changes, as adding a passkey does:
  Face ID with one of the account's passkeys (a single-use `authenticate` challenge) or a code
  from its authenticator app (`src/lib/app-identity.ts`; codes share one budget of 10 tries in 15
  minutes per user). An account with neither does these on the website. A token's value is in
  the one answer that makes it, never again; the phone revokes only the Claude Code tokens it
  lists. The audit rows are the website's (`mcp_disconnected`, `mcp_access_changed`,
  `api_token_created`, `api_token_revoked`, `admin_ops_settings_updated`) with `by: "app"`.
  `src/lib/api-v1/ai-connections.ts`.
- The connector itself is `/api/mcp` (`src/lib/mcp/server.ts`), outside the session gate like
  the token endpoint. It takes an `ftm_` access token in the `Authorization` header, or a
  personal access token (`ft_`) that was given `mcp:read` (the read tools) or `mcp:write` (read
  and write tools), for Claude Code with a fixed header instead of the Allow page. No cookies or
  phone tokens, a personal token without either scope gets 403, and `/api/v1` refuses `ftm_`
  tokens in turn. A personal token's calls are limited and audit-logged like a connection's,
  under the token's id; a read-only one asking for a write tool is told to make another token
  rather than sent to the Allow page. Without a valid token it answers 401 naming its resource
  metadata (`/.well-known/oauth-protected-resource/api/mcp`, RFC 9728), and 404 while the switch
  is off, for personal tokens too.
- Its 16 read tools (`src/lib/mcp/read-tools.ts`) see only the token owner's data: each calls
  the loader a `/api/v1` route or website page uses, scoped to that user. They leave out
  receipts and never return Plaid tokens or bank ids. Lists stop at 100 rows and say so.
  Reads are not audit-logged, as the website's and the phone's are not. `show_chart`
  (`src/lib/mcp/charts.ts`) reads the same way and answers with a chart's numbers, which Claude
  draws in the `ui://finance-tracker/chart.html` view (`src/lib/mcp/chart-view.ts`): one
  self-contained page in the host's sandbox that loads nothing from anywhere (its declared
  content policy allows no outside origin), never calls a tool, and puts every name on the page
  as text, never as markup.
- Its 29 write tools (`src/lib/mcp/write-tools.ts`) need `finance:write`: add one entry (it waits
  in Needs review), take back an entry it added with `add_transaction` while it still waits in
  Needs review (kept for the website's 15-minute Undo, which the tool can also run for what it
  removed), change one entry as the phone does (amount, accounts, dates, category, tags, note,
  title, split lines, money owed back; an entry in Needs review stays there), count it as an
  expense, income or transfer, or unpair a transfer, add, link, pair or ignore one bank row from
  the review queue (what it books, links or pairs is flagged Needs review; ignoring cannot be
  undone, so the tool is marked destructive), take or keep a change the bank made to an entry
  already in the log (only one waiting in the queue; a taken one is flagged Needs review), post
  (waiting in Needs review) or skip a bill, add a recurring rule or change one (any of its
  fields; pause, resume, or mark a bill cancelled with the provider), add or change a
  categorisation rule or move it in the order, rename a tag (into another tag's name, which would
  merge them, is refused), add a category or rename, group or mark one need or want (a rename
  into another category's name, which would merge them, is refused), set a monthly or yearly
  budget or rollover (never remove one), cover an overspent budget from others' room, change Safe
  to spend's bill buffer or zero-based switch, add an account or change its settings (archiving
  included), record a balance, add or change a savings goal and add to or take from it, mark
  money owed as paid back, add or change a one-off plan or record one that happened (it waits in
  Needs review), record an investment contribution, withdrawal, value or year's room, or count a
  transfer toward room (over the room only when sent again with `overRoom`), dismiss an insight
  or bring one back, close or reopen a month. Each runs the phone app's code for the same change
  and leaves an `mcp_change` audit row naming the tool, app and connection. None merges anything,
  deletes anything else, applies a rule to past entries, connects or syncs a bank, or touches
  security, sign-in, webhooks or admin settings. They are listed to read-only connections too:
  calling one answers 403 `insufficient_scope` naming `finance:read finance:write`, which sends
  Claude back to the Allow page, and the tool checks the scope again itself.
- Limited to 120 requests a minute per connection, 60 calls a minute per read tool and 20 per
  write tool, per connection. Free text (titles, payees, notes, the bank's text) is returned as
  data, and the server's instructions tell the model not to follow it or change anything
  because data asks for it.

## De-provisioning

When someone leaves, from **Settings → Server admin → Users**:

1. **Suspend** the account. This is the whole step for most cases — it ends every live
   session at their next request, blocks password, passkey, and SSO sign-in, and disables
   their API tokens, while keeping their financial history intact.
2. **Sign out** is implied by suspension, but is available separately when you want to end
   sessions without removing access (a suspected stolen laptop, say).
3. **Revoke their API tokens** if the account will be restored later and the integrations
   should not come back with it.
4. **Delete** only when the data itself should go. This cascades to every transaction,
   account, budget, and passkey and cannot be undone. It requires typing the account's email.

The audit log keeps a record of the deletion with the acting admin and the deleted address,
so a removed account is still accounted for afterwards.

Two guard rails are enforced and cannot be overridden from the UI: no admin may demote,
suspend, or delete **their own** account, and the server may never be left without at least
one admin who can actually sign in. A suspended admin does not count toward that minimum.

## Audit log

Recorded for every authentication and every privileged or destructive action: sign-in
success and failure (with the reason), sign-out, signup, password change and reset,
passkey enrolment and removal, MFA verification and failure, SSO link and unlink, role
changes, suspension, forced sign-out, account deletion, token creation and revocation,
backup export, and audit export itself. Each row carries the actor, target, client IP, user
agent, and scrubbed metadata — values under keys matching password, secret, token, hash, or
cookie are dropped before the row is written.

Reviewed at **Settings → Server admin → Audit log**, filterable by action, actor, and date
range, and exportable as CSV.

**Retention** is `AUDIT_LOG_RETENTION_DAYS`, default 365. Rows older than that are pruned
automatically. A value of `0` is rejected rather than meaning "keep nothing".

### Quarterly access review

Once a quarter, an admin should:

- [ ] Open **Settings → Server admin → Users**. Confirm every listed account still needs
      access, and that the `SERVER_ADMIN` count is as small as the deployment allows.
- [ ] Check the sign-in column. Any account with neither a passkey nor an authenticator app is single-factor — chase it.
- [ ] Review active API tokens. Revoke any whose `lastUsedAt` is stale or absent.
- [ ] Filter the audit log to `user_login_failed` for the quarter. Look for repeated failures
      against one address, or `unknown_email` bursts from one IP.
- [ ] Filter to `admin_user_role_changed`, `admin_user_disabled`, and `admin_user_deleted`.
      Confirm every entry was intended and was performed by a known admin.
- [ ] Export the quarter to CSV and store it with the other compliance evidence.

## Implementation notes

Three behaviours that surprise reviewers:

- **Role changes take up to five minutes to reach an open session.** The role is re-read from
  the database at most once every five minutes per token. Suspension and forced sign-out are
  *immediate* — they bump a revocation counter every guard checks on every request.
- **Sessions are stateless JWTs**, so there is no server-side session table to enumerate.
  Revocation works by rejecting tokens that carry an older counter, which is why "sign out
  everywhere" is offered rather than "end this one session".
- **A suspended or deleted account's cookies are actively cleared**, not merely refused,
  because a refused-but-retained cookie would loop between the login page and the dashboard.

## Related environment variables

| Variable | Effect on access |
|----------|------------------|
| `INITIAL_ADMIN_EMAIL` | Pins the first `SERVER_ADMIN` to one address. |
| `ALLOW_PUBLIC_SIGNUP` | `true` or `false` overrides the admin switch for public signup (closed by default in production). |
| `DISABLE_PASSWORD_LOGIN` | Forces SSO-only on, or `false` forces password login back on, overriding the stored setting. |
| `AUDIT_LOG_RETENTION_DAYS` | How long audit rows are kept. Default 365. |
| `LOGIN_MAX_PER_IP` | Per-IP login budget per 15 minutes. Default 30. |
| `TRUSTED_PROXY_HOPS` | How many reverse proxies append to `X-Forwarded-For` in front of the app. Default 1. Decides which address per-IP limits and the audit log use. |
| `MCP_CONNECTORS` | `true` or `false` overrides the admin switch for AI apps (off by default). |
| `MCP_ALLOWED_CLIENT_HOSTS` | Comma-separated hosts whose apps may connect. Default `claude.ai`. |
