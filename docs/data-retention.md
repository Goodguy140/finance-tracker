# Data retention and disposal policy

What this deployment stores, how long it keeps it, how it is destroyed, and how to answer a
request from the person the data is about. Like the access control policy it sits beside, it
describes what the application actually does — every retention period and disposal path below
is enforced in code, and the gaps are named as gaps rather than papered over.

This document is self-contained: it states the behaviour rather than pointing at the source,
so it can be read in full by someone who does not have access to the code.

> **This is not legal advice.** It is an engineering description written so that whoever
> operates the deployment can map it onto their own obligations. Which laws apply depends on
> who you host for and where they are — see [Which laws apply](#which-laws-apply). Have
> counsel review this before relying on it for a commercial or institutional deployment.

## Who is responsible

Finance Tracker is self-hosted. Anthropic, the project authors, and any upstream host are
not parties to the data — **the operator of the deployment is the controller** (GDPR) and
the *organization* accountable for it (PIPEDA). If you run this for anyone other than
yourself, the obligations in this document are yours, not the software's.

The software gives you the mechanisms. It does not give you a lawful basis, a privacy
notice, or a breach-response plan; those are yours to write.

## Which laws apply

The deployment's defaults are Canadian — `America/Toronto`, `CAD`, `countryCode` `CA`, and
the TFSA/RRSP/FHSA account types in the data model — so **PIPEDA** is the natural anchor, with
**Quebec's Law 25** where the operator is an enterprise in Quebec and **GDPR/UK GDPR** where
any user is in the EU or UK.

**The household exemption matters more than anything else here.** PIPEDA applies to personal
information collected in the course of *commercial activity*; GDPR Art. 2(2)(c) excludes
processing "in the course of a purely personal or household activity." A single person
tracking their own budget on their own NAS is almost certainly outside both. The exemption
stops applying when the deployment stops being a household one:

| Deployment | Realistically in scope? |
|------------|-------------------------|
| One person, or a household, on private hardware | No — personal/household activity |
| An employer hosting it for staff | Yes — PIPEDA (or provincial equivalent), Law 25, GDPR by user location |
| Offered to others as a product or service, paid or free | Yes, in full |
| `ALLOW_PUBLIC_SIGNUP` unset on an internet-reachable host | Assume yes — you have accepted unknown registrants |

Everything in a financial tracker is **sensitive**: transaction-level spending reveals
health, religion, political affiliation, and relationships. Law 25 and GDPR both raise the
bar for sensitive data, and PIPEDA's Principle 4.3.4 expects consent to scale with
sensitivity. Treat the whole dataset as sensitive rather than trying to grade it.

The governing principle across all three regimes is the same, and it is the one this
document implements — **PIPEDA Principle 4.5**: retain personal information only as long as
necessary for the purpose it was collected, then destroy, erase, or anonymize it.

## What is held

Every table below is user-scoped unless noted. "Sensitive" marks data whose disclosure would
directly harm the person.

| Data | Model(s) | Sensitive | Why it is held |
|------|----------|:---------:|----------------|
| Transactions, splits, accounts, categories, budgets, recurring rules, investment flows, portfolio snapshots | `Transaction`, `SplitTransactionPart`, `Account`, `Category`, `Budget`, `YearlyBudget`, `RecurringTransaction`, `InvestmentFlow`, `ContributionRoom`, `PortfolioSnapshot` | ● | The product. Financial history the user entered. |
| Balances, goals and plans | `AccountBalanceSnapshot` (balance history), `SavingsGoal`, `PlannedTransaction`, `AccountReconciliation` (statement balances) | ● | Net worth, projections, goals and reconciling against statements. |
| Derived history | `FinancialScoreSnapshot` (the score and its factors each month), `MonthClose` (months closed on the monthly review) | ● | Trends over time. Worked out from the records above. |
| Organising the log | `TransactionRule`, `TransactionRuleSplit`, `Tag`, `TransactionTag`, `HiddenTitleSuggestion`, `SavedSearch`, `InsightDismissal`, `InsightPreference`, `PlaidCategoryMapping` | | Rules, tags, saved searches and insight preferences the user set. Rule and search texts can name merchants. |
| Receipts | `TransactionAttachment` (the file itself, in the database) | ● | Photos or PDFs the user keeps with an entry. Up to 8 MB each, 500 MB per user. |
| Just-deleted entries | `DeletedTransaction` (a full copy of the entry, as JSON) | ● | The Undo button after a delete. See the schedule below. |
| Third-party names and shares | `SubscriptionMember`, `SubscriptionShareStatus`, `OwedShare` (who owes part of an expense) | ● | Cost-splitting and reimbursements. **These are people who never signed up** — see [Third parties in the data](#third-parties-in-the-data). |
| Identity and profile | `User` (email, display name, timezone, country, role, birth year if given) | | Authentication, localization, and the retirement and score figures that need an age. |
| Password hash | `User.passwordHash` (bcrypt, cost 12) | ● | Credential. |
| Passkeys, authenticator apps and recovery codes | `WebAuthnCredential`, `TotpCredential` (secret encrypted with `SERVER_SETTINGS_ENCRYPTION_KEY`), `RecoveryCode` (bcrypt) | ● | Second factor. |
| SSO linkage | `AuthAccount` (provider and the provider's account id) | | OIDC sign-in. The `accessToken`, `refreshToken` and `idToken` columns are always empty: provider tokens are not stored, and migration `20260904121000` cleared the ones older versions kept. |
| API tokens | `PersonalAccessToken` (SHA-256 hash, prefix, scopes, `lastUsedAt`) | ● | Machine access. |
| Phone app sign-ins | `AppDevice` (device name, platform, app version, SHA-256 hash of the token, `lastUsedAt`), `AppSignInCode` (hash of a one-time code, for one minute) | ● | The phone app. |
| AI app connections | `McpConnection` (the app's client ID, host, name and return address, scopes, SHA-256 hashes of the access and refresh tokens, `lastUsedAt`), `McpAuthCode` (hash of a one-time code and the PKCE challenge, for one minute) | ● | Claude reading the user's finances (Settings → Security → Connected AI apps). |
| Audit trail | `AuditLog` (actor, target, **IP address**, **user agent**, scrubbed metadata) | ● | Security and accountability. IP and UA are personal data in their own right. |
| Alert bookkeeping | `BudgetAlertNotification` (month, category, severity) | | Stops one alert per severity per month repeating. |
| Notification settings | `ChargeAlertSetting`, `PushDevice` (the browser's push endpoint and keys), `CalendarFeed` (a hash of the private calendar link) | | Large-charge alerts, phone notifications and the calendar feed. |
| Webhooks | `WebhookEndpoint` (address, events, signing secret encrypted at rest), `WebhookDelivery` (each event's JSON body) | ● | Signed events to the user's own automations. A body can hold an entry's amount and title. |
| Dashboard layout | `DashboardLayout` | | Which cards the user shows and where. |
| Transient auth state | `MfaChallenge`, `PasswordResetToken`, `RateLimitEntry` | | Single ceremonies and abuse limits. |
| Bank connections | `PlaidItem` (`accessTokenEnc`, institution, sync cursor), `PlaidAccount` | ● | Plaid bank sync. The access token is a **live credential for the user's bank feed**, encrypted at rest with `SERVER_SETTINGS_ENCRYPTION_KEY`. |
| Un-reviewed bank transactions | `PlaidStagedTransaction` | ● | Transactions pulled from the bank that the user has not yet linked, added, or ignored. Full financial detail, not yet in the log. |
| Verification marks | `TransactionVerification` | | Records that a transaction was confirmed against a bank record; drives the Verified badge. |
| Server configuration | `ServerSetting` (encrypted at rest) | | OAuth **and Plaid** secrets, sign-in policy. |
| Unused | `Session` | | **Dead table.** Sessions are stateless JWTs; nothing reads or writes this model. |

## Retention schedule

| Data | Retained for | Disposal mechanism |
|------|--------------|--------------------|
| All financial records, including receipts, balance history, score history and closed months | **Until the user deletes them.** No automatic expiry. | Cascade on account deletion; bulk wipe via **Settings → Backup & export → Clear financial data** |
| `User`, credentials, passkeys, authenticator apps, recovery codes, SSO links, API tokens, signed-in phones, AI app connections, webhooks, push devices, the calendar link | Life of the account, or until the user removes them | `onDelete: Cascade` from `User` |
| `DeletedTransaction` | Usable for **15 minutes**; the row stays until the user's next delete, a reset, a restore or account deletion | Pruned when the same user next deletes something |
| Receipts on a deleted entry | Unlinked and kept with its `DeletedTransaction` row, so Undo can put them back | Deleted with that row |
| `WebhookDelivery` | **30 days** | Pruned by the hourly sweep (off when `EMAIL_DIGEST_SCHEDULER=false`) |
| `AppDevice` | Until the phone or the user signs it out, **90 days** without use, or a password change | Deleted on sign-out; an idled-out or revoked one is deleted the next time it is used or listed |
| `AppSignInCode` | **1 minute** | Deleted on first use; expired ones are cleared at the user's next sign-in from the app |
| `McpConnection` | Until the user disconnects it, **30 days** without use, a password change, or an admin turning AI apps off | Deleted on disconnect or when the switch goes off; an idled-out or revoked one is deleted the next time it is used or listed |
| `McpAuthCode` | **1 minute** | Deleted on first use; expired ones are cleared at the user's next Allow |
| `PushDevice` | Until the user removes it, the push service reports it gone, or 10 sends in a row fail | Deleted on any of those |
| `AuditLog` | `AUDIT_LOG_RETENTION_DAYS`, **default 365** | Probabilistic sweep, ~1 write in 200 |
| `MfaChallenge` | Minutes. Deleted the moment it is consumed | Delete on use; sweep ~1 ceremony in 20 |
| `RateLimitEntry` | Until `resetAt` | Cleared on success; sweep ~1 check in 50 |
| `PasswordResetToken` | Unusable after 30 min — **but the row is never deleted** | None. See [Known gaps](#known-gaps) |
| `BudgetAlertNotification` | Indefinite | Only on account deletion, reset, or restore |
| `PlaidItem`, `PlaidAccount` | Until the user unlinks the bank, withdraws consent at Plaid, or the account is deleted | `/item/remove` at Plaid **then** delete — see [Bank connections](#bank-connections-plaid) |
| `PlaidStagedTransaction` | Life of the bank connection; withdrawn and superseded rows **30 days** | Unlink, withdrawn consent, or account deletion; the sync prunes the rest. See below. |
| `TransactionVerification` | Life of the transaction it marks; Plaid ids only while the connection lives | `onDelete: Cascade` from `Transaction`; ids cleared on unlink or withdrawn consent |
| `ServerSetting` | Life of the deployment | Overwritten on change |

`PlaidStagedTransaction` rows are kept even after the user has dealt with them, including ones they
chose to ignore. The `(userId, plaidTransactionId)` pair is the idempotency key for the whole sync:
it is what stops a re-sync re-proposing a transaction that was already added, or re-suggesting one the
user explicitly declined. Pruning them would trade a little storage for duplicate financial records,
which is the wrong trade. The alternative — a tombstone table holding only the ids — keeps the same
personal data under a different name, so it is not a genuine improvement.

Two statuses are not an idempotency key, because Plaid never re-issues their ids: rows the bank
withdrew before anyone decided (`REMOVED_BY_PLAID`) and pending rows their posted successor replaced
(`SUPERSEDED`). Each successful sync deletes these once they are 30 days old
(`pruneSpentStagedRows`, `src/lib/plaid/purge.ts`); the grace period covers the late `removed`
and pending → posted deliveries that can still refer to them.

The key is only needed while the connection lives. Unlinking deletes the item, its accounts and
its whole queue, and clears the Plaid ids from `TransactionVerification` — the badge keeps only
the fact of verification and the bank's name. The same purge runs when the user withdraws
consent at Plaid rather than here: a `USER_PERMISSION_REVOKED` webhook removes the item at Plaid
and then purges it, and `USER_ACCOUNT_REVOKED` purges the one account named. The user's
committed transactions are never touched by either.

### Why financial records have no expiry

Deliberate, and defensible under Principle 4.5: the purpose of a finance tracker is
longitudinal — a five-year spending trend needs five years of transactions, so "as long as
necessary" is "as long as the user wants the history." The user, not a timer, decides.

Auto-deleting would also cut against the user's own obligations. The CRA expects individuals
to keep records supporting a return for **six years** from the end of the tax year, and this
data backs TFSA, RRSP, and FHSA contribution room. Silently deleting a four-year-old
transaction could destroy a record its owner is required to hold.

**This makes deletion a user action, so it must be reachable and honest — which is the
substance of the rest of this document.**

## Disposal

### What account deletion actually destroys

Both paths — self-service (**Settings → Backup & export → Delete account**, type `DELETE`) and admin
(**Settings → Server admin → Users**, type the account's email) — run
`prisma.user.delete`, and every user-owned relation cascades: transactions, splits, owed
shares, receipts, accounts, balance history, categories, budgets, recurring rules, goals,
plans, reconciliations, score history, closed months, rules, tags, saved searches,
subscription members and their share statuses, investment flows, portfolio snapshots, Undo
rows, passkeys, authenticator apps, recovery codes, SSO links, API tokens, webhooks and their
deliveries, push devices, the calendar link, reset tokens, and alert bookkeeping. It cannot be
undone. A sole active admin cannot delete their own account; they must promote someone first.

**Two things deliberately survive**, and both need to be disclosed in your privacy notice:

1. **The audit trail.** `AuditLog.userId` is `SetNull`, so the rows persist without an actor
   link — but an admin deletion writes the deleted address into `metadata` on purpose, so
   the removal stays accountable. The audit row is written *before* the delete, and the
   target's address is stored as a plain string rather than a foreign key, so it survives the
   cascade intact. The email of a deleted user therefore remains readable for up to
   `AUDIT_LOG_RETENTION_DAYS`.
2. **`ServerSetting.updatedByUserId`** is `SetNull`; who configured what becomes anonymous.

Retaining (1) against an erasure request is defensible — GDPR Art. 17(3) carves erasure back
where processing is needed for the establishment or defence of legal claims (e), or to meet a
legal obligation (b) where one mandates log retention, and PIPEDA's security-safeguards
principle points the same way — but it is defensible **only because it is bounded**. An
unbounded audit log holding deleted users' emails forever would not be defensible. This is the
reason `AUDIT_LOG_RETENTION_DAYS=0` is rejected rather than treated as "keep nothing," and the
reason you should not raise the value without a stated reason.
### Erasing financial data without closing the account

**Settings → Backup & export → Clear financial data**, confirmed by typing `RESET FINANCIAL DATA`,
drops every financial row in one transaction (score history and closed months included) and
re-seeds default categories. It writes a `user_financial_data_reset` audit row. The account,
its credentials, its notification and webhook settings, and its audit history remain. Use
this when someone wants their history gone but their login kept.

### Deletion is not destruction on disk

Three layers outlive a `DELETE` statement. A policy that stops at the application layer is
incomplete, and this is where most self-hosted deployments actually leak.

**1. SQLite does not zero freed pages.** Deleted rows sit in the freelist until overwritten,
recoverable with a hex editor. After any bulk deletion — an account closure, a data reset —
reclaim the space:

```bash
sqlite3 /data/app.db "VACUUM;"
```

`VACUUM` rewrites the database into a fresh file and drops the freelist. Stop the container
first; it is not safe to run against a live writer. For a stronger guarantee, set
`PRAGMA secure_delete = ON` so freed pages are zeroed as they are released, at some write
cost.

**2. Snapshots and backups.** The TrueNAS dataset holding `/data` is almost certainly
snapshotted. A deleted account is still present in every snapshot taken before the deletion,
and it comes back in full if one is rolled back. **An erasure request is not complete until
the retention window on those snapshots has passed.** Decide that window deliberately, write
it down here, and tell users what it is:

> Snapshot retention for this deployment: `____` days. Erasure requests are fully effective
> after this period; rollbacks within it will restore erased data.

**3. The app's own daily backups.** Unless turned off (Admin → Operations, or
`DATABASE_BACKUPS=false`), the app copies the whole database once a day into a `backups`
folder beside it (`/data/backups` in the image). It keeps the last 14 days of copies by default
(`BACKUP_KEEP_DAYS`) **plus the newest copy of each of the last six months**, so a deleted
account survives in those copies for up to about six months. To complete an erasure sooner,
delete the copies made before it from that folder. The copies sit on the same volume as the
database, so they also inherit its snapshots.

**4. Exported files.** Covered below — they are the most dangerous artifacts this system
produces.

### Disposing of exports and backups

`GET /api/backup/export/me` returns the user's full financial history as JSON. Before it is
written, the password hash, every OAuth token and every reset token are blanked, and it never
carries passkeys, authenticator secrets, API tokens, webhook secrets, the calendar link or
bank connections, so a file cannot be used to get in.

**A backup file is still the most sensitive thing this system produces**: every transaction,
balance and note the user ever recorded, and the names of the people they split costs with.
The audit CSV from **Settings → Server admin → Audit log** is personal data too: it carries IP
addresses and user agents.

Accordingly:

- Never store an export on shared, synced, or cloud-backed storage.
- Encrypt any export kept longer than the moment it is used (`age`, `gpg`, or an encrypted
  volume).
- Delete exports as soon as their purpose is served, and `shred -u` them on spinning disks.
- Treat a leaked export as a breach of that person's financial history (see
  [If there is a breach](#if-there-is-a-breach)).
- If you retain exports as operational backups, **their retention period is the real
  retention period for the whole dataset.** Record it:

> Backup retention for this deployment: `____` days.

### Decommissioning the deployment

When the deployment is retired, destroy the data rather than leaving a stale volume behind:

1. Export anything users are entitled to keep, and deliver it, before destroying anything.
2. Stop the container.
3. Destroy the `/data` volume — and every snapshot of it, which is the step people forget.
4. Delete backup copies and any exported JSON or CSV wherever they were filed.
5. Rotate `NEXTAUTH_SECRET`, `SERVER_SETTINGS_ENCRYPTION_KEY`, SMTP credentials, and every
   OAuth client secret, so a recovered volume is inert.
6. On physical media, `blkdiscard` an SSD or overwrite a disk; on a cloud volume, rely on the
   provider's destruction guarantee and record it.

## Answering a request from a user

PIPEDA gives **30 days** to respond to an access request; GDPR gives **one month**; Law 25
gives **30 days**. Before acting, verify the requester — an erasure request honoured for an
impersonator is itself a breach. Require a signed-in session with the passkey step-up, or
out-of-band confirmation you already trust.

| Right | How to satisfy it | Where |
|-------|-------------------|-------|
| **Access** (PIPEDA 4.9, GDPR 15) | The JSON export holds the user's financial records; see the limits below | **Settings → Backup & export**, or `GET /api/backup/export/me` |
| **Portability** (GDPR 20, Law 25) | Same export — structured, machine-readable JSON | as above |
| **Correction** (PIPEDA 4.9.5, GDPR 16) | The user edits their own records directly; profile via **Settings → Profile** | in-app |
| **Erasure** (GDPR 17, Law 25) | Delete the account, or clear financial data only | **Settings → Backup & export** / admin **Users** |
| **Withdraw consent** (PIPEDA 4.3.8) | Suspend, then delete if asked. Suspension halts processing without destroying data | admin **Users** |
| **Object / restrict** (GDPR 18, 21) | Suspension is the mechanism — all access and token use stops | admin **Users** |

Note two limits when you answer:

- The export **excludes sign-in methods and anything that grants access** by design:
  passkeys, authenticator apps, recovery codes, API tokens, webhooks, the calendar link and
  phone notification devices. Restoring them would hand a file holder a way in. What they are
  (device names, creation dates, webhook addresses) is visible to the user in
  **Settings → Security**, **Settings → Developer** and **Settings → Notifications**, which
  satisfies access; say so rather than claiming the export is exhaustive.
- It also leaves out **receipts** (the files), **bank connections** and the dashboard layout.
  Receipts can be downloaded one by one from each entry.
- The export **does not include the user's `AuditLog` rows.** They are personal data about
  the requester and are in scope for an access request. Pull them by hand from
  **Settings → Server admin → Audit log**, filtered to that actor, and include them.

### If there is a breach

PIPEDA requires reporting to the Privacy Commissioner and notifying affected individuals
where there is a **real risk of significant harm** — which financial data, credentials, or
an exported backup will almost always meet. GDPR requires notifying the supervisory
authority within **72 hours**. Law 25 requires prompt notification and a register of
incidents.

**PIPEDA also requires you to keep a record of every breach — including ones you decide not
to report — for 24 months.** That record is itself a retention obligation this application
does not implement; keep it outside the app, and do not let the 365-day audit window quietly
destroy your evidence. Export the relevant audit CSV and file it with the breach record.

## Third parties in the data

Two categories of personal data here belong to people who are not users and cannot exercise
rights through the app:

**Subscription members and people who owe a share.** `SubscriptionMember.name` and their
payment status, and `OwedShare.name` on a split expense, are data about a real person — a
roommate, a partner — entered by someone else. They have no account and no
way to request access or deletion. If your deployment is in scope for PIPEDA or GDPR, you
are processing their data. In practice: keep names minimal (a first name, not a full legal
name), and honour a deletion request by editing or removing the member on the owning user's
behalf.

**Recipients of outbound mail.** Email sent through SMTP carries financial data in plaintext:
budget alerts (category and spend), the weekly or monthly digest (totals, top categories, the
biggest purchases with their titles, budgets and upcoming bills), bill reminders (bill names and amounts) and large-charge alerts (the
charge and its amount). It goes to whatever mail provider `SMTP_HOST` points at, retained under
*their* policy and not this one. If that is a third-party service, it is a processor: you need
a data processing agreement, and a cross-border transfer assessment if it is outside your
jurisdiction. Self-hosting the relay, or leaving every email notification off, avoids this.

**Phone notification services.** A phone notification is delivered through the push service
of the user's browser (Google for Chrome and Android, Apple for Safari, Mozilla for Firefox,
Microsoft for Edge). The message is end-to-end encrypted to the device (RFC 8291), so the
service sees only that a message was sent, when, and to which device.

**User webhooks.** A webhook sends signed JSON to an address the user chose: their own Home
Assistant, n8n, or any public https endpoint. Events such as `transaction.created` carry an
entry's amount, date and title. Whoever runs that endpoint holds a copy under their own
policy; on a deployment that serves other people, they are the user's choice of recipient,
not yours, but say so in your notice.

**Calendar apps.** The private calendar link is fetched by whatever calendar the user
subscribes with (Google, Apple, Outlook). Its events name bills and subscriptions with their
amounts, and that service keeps its own copy.

Your OIDC providers (Google, Authentik) are processors for the identity data they return.

### Bank connections (Plaid)

When a user links a bank, **Plaid holds its own copy of that account's transaction history**,
under Plaid's retention policy and not this one, processed in the United States. Plaid is a
processor: if your deployment is in scope for PIPEDA or GDPR you need a data processing
agreement with them and a cross-border transfer assessment. Nothing in this repository can
delete data from Plaid's side — that is a request to Plaid.

**Unlinking is the only thing that actually ends access.** Deleting the `PlaidItem` row does
not: the item stays live at Plaid, keeps billing, and keeps its standing permission on the
bank account — and once the local row is gone, nothing records which item to revoke. Plaid's
`/item/remove` must therefore be called *first*, and the local row deleted only once it
succeeds.

Account deletion, admin deletion of a user, and **Settings → Backup & export → Clear financial data**
each route through `revokePlaidItemsForUser` (`src/lib/plaid/unlink.ts`) before anything
cascades, and **refuse the whole operation if any connection cannot be revoked** — the user
is told to retry or unlink manually rather than having a connection silently stranded. The
refusal names the affected item ids so they can be removed from the Plaid dashboard by hand.

A connection that cannot be revoked because Plaid is switched off at the server level is
also refused rather than deleted: the bank is still live at Plaid whatever this deployment
thinks, so removing the only record of it would strand it permanently.

Consent withdrawn at Plaid (`USER_PERMISSION_REVOKED`) follows the same order: `/item/remove`
first, then the purge. If removal fails, the webhook answers 500 and Plaid redelivers it; nothing
is deleted until the connection has ended.

**Plaid bills per connected bank per month, working or not.** Connections that cannot sync —
awaiting re-authentication, lapsed consent, or feeding no account — are therefore flagged in
**Settings → Connected banks** as costing money for nothing, and connecting the same bank twice is
refused outright (the second, redundant connection is revoked at Plaid rather than merely
discarded, since exchanging a token creates a billable item whether or not it is stored).

Bank connections are **never included in a backup export** — not the access token, not the
item, not the staged transactions — for the same reason passkeys are not: restoring one on
another deployment would hand that deployment a working connection to someone's bank. An
export does carry `TransactionVerification` rows, but stripped of every Plaid identifier, so a
restored transaction still shows as verified without implying a live link.

## Known gaps

Named honestly, because a policy that overstates what the code does is worse than none.

- **`PasswordResetToken` rows are never deleted.** They expire after 30 minutes and are
  marked `usedAt`, but nothing prunes them — the only deletions are on account deletion and
  backup restore. The table grows for the life of the deployment, holding a bcrypt hash, a
  `userId`, and timestamps per reset. Low sensitivity, but it is retention without a limit,
  which is exactly what Principle 4.5 prohibits. It wants the same probabilistic sweep the
  other transient tables already have.
- **`BudgetAlertNotification` rows are never pruned.** Harmless in volume, but they record
  which categories a user overspent and when, kept indefinitely with no stated purpose past
  the month they cover.
- **The `Session` model is dead schema.** It stores nothing, but it appears in the schema and
  invites reviewers to conclude sessions are server-side and revocable per-session. They are
  not; see the access control policy.
- **Undo rows are pruned lazily.** A `DeletedTransaction` stops being usable after 15
  minutes, but the row (a full copy of the deleted entry, and any receipts it unlinked) is
  removed only at that user's next delete, a reset, a restore or account deletion. Someone who
  deletes one entry and never deletes another keeps that copy.
- **Webhook deliveries are pruned by the hourly sweep**, which `EMAIL_DIGEST_SCHEDULER=false`
  turns off. With it off, delivery bodies are kept until the account is deleted.
- **Retention sweeps are probabilistic and piggyback on traffic.** A deployment that goes
  quiet stops pruning: rows past their retention period survive until the next qualifying
  request. Audit rows on an idle server can outlive `AUDIT_LOG_RETENTION_DAYS` by a wide
  margin. On a deployment that must evidence its retention period, run a periodic sweep
  rather than relying on traffic.

## Annual retention review

Once a year, alongside the quarterly access review in the access control policy:

- [ ] Confirm `AUDIT_LOG_RETENTION_DAYS` still matches what your privacy notice claims.
- [ ] Check for audit rows past their retention period — a non-zero count means the
      probabilistic sweep is not keeping up:

      ```bash
      sqlite3 /data/app.db "SELECT COUNT(*) FROM AuditLog WHERE createdAt < (strftime('%s','now','-365 days') * 1000);"
      ```

      Prisma stores `DateTime` as an **integer of milliseconds since the epoch**, not as text,
      despite the column being declared `DATETIME`. Comparing against `datetime('now', ...)`
      compares an integer to a string, which in SQLite is always true — it returns every row
      and reads as a totally broken sweep. Multiply by 1000 and compare numerically.
- [ ] Check `PasswordResetToken` and `BudgetAlertNotification` row counts; clear them out
      manually until the gaps above are closed.
- [ ] List every export and backup copy in existence. Delete the ones past their purpose.
- [ ] Confirm the snapshot and backup retention windows written into this document are still
      the real ones.
- [ ] Confirm suspended accounts still need their data kept. Suspension is not disposal —
      an account suspended two years ago is retention without a purpose.
- [ ] Re-check the processor list: `SMTP_HOST`, OIDC providers, Plaid, and where backups are stored.
      Users' webhook addresses (Settings → Developer, per user) and phone notification services
      are recipients too.
- [ ] Reconcile linked Plaid items against the Plaid dashboard: any item live there but absent here is
      an orphan still holding bank access, and should be removed.
- [ ] `VACUUM` the database if there has been bulk deletion since the last review.

## Related environment variables

| Variable | Effect on retention |
|----------|---------------------|
| `AUDIT_LOG_RETENTION_DAYS` | How long audit rows — including IPs and deleted users' emails — are kept. Default 365. `0` is rejected. |
| `DATABASE_BACKUPS` / `BACKUP_KEEP_DAYS` / `BACKUP_DIR` | The app's daily database copies: off when `false`; daily copies kept (default 14) on top of one copy per month for six months; where they are written (default `backups` beside the database). |
| `DATABASE_URL` | Where the data lives. Defaults to `file:/data/app.db`; that volume's snapshot policy is part of your real retention period. |
| `SMTP_HOST` / `SMTP_USER` / `SMTP_FROM` | Sends financial detail to a third party under their retention policy. Unset means no email leaves the deployment. |
| `EMAIL_DIGEST_SCHEDULER` | `false` stops the hourly sweep, and with it the 30-day pruning of webhook deliveries. |
| `SERVER_SETTINGS_ENCRYPTION_KEY` | Encrypts `ServerSetting` **and every Plaid access token** at rest. Rotate on decommission — note that rotating it on a live deployment makes linked banks unreadable and they must be relinked. |
| `PLAID_CLIENT_ID` / `PLAID_SECRET` | Plaid API credentials. Override the encrypted `plaid.*` server settings when **both** are set. Do not determine retention, but govern whether bank data is pulled at all. |
| `PLAID_ENV` | `sandbox` (default) or `production`. Only consulted when the two above are set. Sandbox items hold no real bank data. |
| `NEXTAUTH_SECRET` | Signs sessions. Rotate on decommission so old volumes are inert. |
