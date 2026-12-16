# Finance Tracker for iPhone

An Expo (React Native) app that signs in to your own Finance Tracker server and shows your
finances on the phone. It lives beside the server in this repository but is its own project, with
its own `package.json`, lockfile, lint and tests. The server's tools ignore this folder.

What it does so far: sign in (with Face ID if you want it); see safe to spend, spending so far and
by category, budgets and what is due; post or skip recurring bills and pay; see your financial score and insights, your accounts,
net worth and each account's register; browse, search, add (with no connection too) and edit
transactions with receipts; share a receipt or a bank statement (CSV, OFX or QFX) to it from Photos, Mail or Files; say "Log an expense
in Finances" to Siri; put safe to spend and the week's bills on the Home Screen; review what your
banks sent (the Review tab); connect and fix banks (Settings → Bank connections); get bill,
charge and budget alerts (Settings → Alerts); and manage Claude and other AI apps connected to your
finances, with Claude Code tokens (Settings → AI Apps).
`docs/features.md` in the repository root lists it screen by screen.

## How sign-in works

The app never sees your password. It asks for your server's address, checks
`GET /api/v1/server`, then opens your server's own sign-in page in the system sign-in sheet
(OAuth 2.0 for native apps with PKCE). You sign in there as on the web, with your password,
passkey or single sign-on, and press **Allow**. The server sends back a one-time code that the app
swaps for a device token (`ftd_…`), kept in the iPhone's Keychain on this device only. Each phone
shows under **Settings → Security → Signed-in apps** on the web, with Sign out.

The server side is `src/lib/app-devices.ts` and the `/api/v1/app/*` routes; the app side is
`src/utils/sign-in.ts` (pure, tested) and `src/session/`.

### Face ID with a passkey, on the home server

A build can be made for one server, its **home server**. With that server, the sign-in screen
offers **Sign In with Face ID**: iOS's own passkey sheet, using a passkey added for that server on
the web (Settings → Security), with no browser sheet and no Allow page. The server checks it as
its login page does (`src/lib/app-passkey-sign-in.ts`, `POST /api/v1/app/passkey/options` and
`/token`) and answers with the same device token.

iOS lets an app use a domain's passkeys only when both sides name each other:

- the app's entitlements list `webcredentials:<domain>` (and `applinks:<domain>`, for bank
  sign-ins, below), which `app.config.ts` adds from **`HOME_SERVER_DOMAIN`** when building;
- the server serves `/.well-known/apple-app-site-association` naming the app, which it does only
  when **`APPLE_APP_ID`** is set (`C5SNKYWDNZ.com.goodguy140.financetracker`, the Team ID and the
  bundle id).

The domain is never written in this repository. Set it once on expo.dev → the project →
Environment variables: name `HOME_SERVER_DOMAIN`, value the server's domain (no `https://`),
environment **production**, visibility **Plain text** or **Sensitive** (not Secret: EAS reads it
on the computer that starts the build, where secrets are hidden). Builds without it work as before.

Settings → Security → Passkeys lists the account's passkeys and, on the home server, adds one:
Face ID with a passkey the account has (or a code from its authenticator app) confirms it's you,
then iOS saves the new passkey (`src/lib/app-passkeys.ts`, `GET`/`POST /api/v1/app/passkeys` and
`POST /api/v1/app/passkeys/options`). An account with neither adds its first one on the website,
which asks for the password the app never sees and shows the recovery codes. A build without
`Passkeys.register` says to update.

Every other server still works: the app signs in through its web page, and the sign-in screen says
that Face ID sign-in and connecting banks are not available there. The app and passkey code:
`passkeys/Passkeys.swift` (an inline module), `src/session/passkeys.ts`,
`src/utils/passkey-sign-in.ts`, `src/utils/passkey-add.ts` and `src/utils/home-server.ts`.

### Connecting banks in the app

Settings → Bank connections lists each bank, what it needs and where each of its accounts'
transactions go, on any server, and syncs them by hand (Sync Now on a bank, or Sync All), since
a server's background sweep can be off. On the home server it also connects a bank and fixes one (signing
in again, renewing access, sharing new accounts) with Plaid Link's iOS SDK
(`react-native-plaid-link-sdk`): Face ID first, with the same passkey, because the website asks
"Confirm it's you" before a bank connection too. The server's side is `src/lib/app-bank-link.ts`.

Many banks sign you in on their own site or app, then send you back to Plaid Link. On iOS that
return address must be an https link that opens the app: the server's `/plaid/oauth`, which its
app-site association hands to the app (`applinks:`), and which must also be added in the Plaid
dashboard's API settings under **Allowed redirect URIs** as `https://<domain>/plaid/oauth`.
Link picks the return up itself; the app only keeps the link from changing screen
(`src/utils/system-path.ts`). The app code: `src/screens/banks.tsx`, `src/session/bank-link.ts`
and `src/utils/banks.ts`.

## Layout

| Folder | What is in it |
| --- | --- |
| `src/app/` | Expo Router routes only: `_layout.tsx`, `sign-in.tsx`, and `(tabs)/` with one stack per tab (`(home)`, `transactions`, `review`, `budgets`, `settings`) |
| `src/screens/` | What each route shows |
| `src/components/` | Pieces shared between screens: sections, form rows, progress bars, budget lines, the Undo bar |
| `src/session/` | The stored sign-in (Keychain), the sign-in flow, the session provider |
| `src/notifications/` | Alerts: asking iOS, registering the phone's Apple push token with the server, and opening the right screen when one is tapped |
| `src/api/` | Calls to the server's `/api/v1` routes, their types (`types.ts`), and the TanStack Query cache every screen reads through (`query.tsx`) |
| `src/widgets/` | The Home Screen widgets (`'widget'` components run by iOS, not the app) and `update.ts`, which writes Home's numbers to them |
| `src/launch/` | What opens the app on a screen from outside it: a receipt or statement shared from another app, Siri |
| `app-intents/` | Swift for Siri and the Shortcuts app ("Log an expense"), compiled into the app (Expo inline modules) |
| `passkeys/` | Swift for Face ID sign-in with a passkey and adding one (`ASAuthorizationController`), compiled into the app the same way |
| `app.config.ts` | `app.json` plus the home server (`HOME_SERVER_DOMAIN`, see How sign-in works) |
| `plugins/` | Local config plugins. `share-statements.js` lets the share extension pass a CSV, OFX or QFX statement on as a file; it is listed before `expo-sharing` in `app.json` so that it runs after expo-sharing writes the extension |
| `src/utils/` | Plain functions with unit tests beside them |
| `src/state/` | Small app-wide state outside the server cache (the Undo offer after a delete) |
| `src/constants/theme.ts` | Colours and spacing, matching the web app |

## Checks

```bash
npm ci
npm run lint
npm run typecheck
npm test
```

CI runs these, plus a Metro bundle of the iOS app, on every pull request (the `mobile` job in
`.github/workflows/test.yml`).

To try the app on a phone during development, `npx expo start` and a development build; Expo Go
does not include every native module this app may use later.

## TestFlight

Builds are made on EAS (Expo's cloud Macs) and sent to TestFlight. There is no App Store release;
the app is installed through TestFlight only.

**First build, once, by hand.** EAS will not create the Apple distribution certificate without
someone answering its prompts, so the very first build is run from a computer:

```bash
cd mobile
npm ci
npx eas-cli@latest build --platform ios --profile production --auto-submit
```

It asks to log in to Expo, to create the EAS project, to log in to Apple (Apple ID and the
two-factor code) and to generate a distribution certificate and provisioning profile; say yes to
each. Before uploading it asks for the app's name on App Store Connect (any free name; the Home
Screen shows "Finances" either way) and which App Store Connect API key to use.

**After that,** run the **iOS TestFlight** workflow from the Actions tab on GitHub (Run workflow
on `main`). It needs the `EXPO_TOKEN` repository secret, the App Store Connect app id in
`eas.json` (`submit.production.ios.ascAppId`) and the EAS project id in `app.json`. Build numbers
go up by themselves (`autoIncrement`, kept on EAS).

**Again by hand when the app gains an extension or a capability.** Associated Domains (Face ID
sign-in, from `HOME_SERVER_DOMAIN`) is one; so are the share sheet and the widgets, app
extensions with their own bundle ids
(`com.goodguy140.financetracker.expo-sharing-extension` and `….ExpoWidgetsTarget`), and all three
share the App Group `group.com.goodguy140.financetracker`. EAS registers those with Apple and makes
their provisioning profiles only while someone is logged in to Apple, so after such a change the
workflow fails on credentials until one build is run from a computer as above (`git pull` first:
a build from a computer uploads that checkout, not `main`). Workflow builds work again after it.

The App Store Connect entry for the app was created by hand: Apple does not let an API key
create one, so `eas submit` gets a 403 if `ascAppId` is missing.

`.easignore` at the repository root limits what EAS uploads to this folder, so a local checkout's
databases and `.env` never leave the computer.

| Setting | Where | Value |
| --- | --- | --- |
| Bundle id | `app.json` `ios.bundleIdentifier` | `com.goodguy140.financetracker` |
| Home server (Face ID sign-in) | EAS environment variable `HOME_SERVER_DOMAIN` (production) | The server's domain; never committed |
| App Group (app, share sheet, widgets) | `expo-sharing` and `expo-widgets` defaults | `group.com.goodguy140.financetracker` |
| URL scheme (sign-in redirect) | `app.json` `scheme` | `financetracker`, must match `APP_REDIRECT_URI` on the server |
| Apple team | `eas.json` `submit.production.ios.appleTeamId` | `C5SNKYWDNZ` |
| App Store Connect app (Apple ID) | `eas.json` `submit.production.ios.ascAppId` | `6829763438` |
| EAS project | `app.json` `extra.eas.projectId` | `@goodguy140/finance-tracker` |

## Updates without a new build

Builds include `expo-updates`, so changes to the app's JavaScript, styles and images can reach
phones through EAS Update, with no new build and no TestFlight upload. Build 16 and earlier came
before it and never receive updates; the first build made after it replaces them.

**What still needs a build.** Anything compiled into the app: a package with native code, a change
to `app.json`, `app.config.ts` or a config plugin's options, a plugin in `plugins/`, Swift in
`app-intents/` or `passkeys/`, the widget layouts in `src/widgets/`, and an Expo SDK upgrade.

**Runtime version.** `runtimeVersion` in `app.json` uses the fingerprint policy: a hash of
everything in that list (`fingerprint.config.js` adds the four folders Expo's hash leaves out).
An update reaches only builds made from the same native code, so after a native change it simply
skips older builds rather than running code they cannot support. An update that a build should
have got and did not usually means the two were made from different native code: compare the
runtime version `eas update` prints with the build's on expo.dev.

**Which update a phone runs.** Settings → About this app shows the build number, the update's
publish time and ID (or None for the build's own code), the channel and the first 7 characters of
the runtime version. A downloaded update starts the next time the app opens; **Restart Now** there
starts it at once.

**Channel.** Builds from the `production` profile in `eas.json` (the iOS TestFlight workflow and
builds by hand) take updates published to the `production` channel.

**Publishing**, from a computer signed in to Expo (`npx eas-cli@latest whoami`), on an up-to-date
checkout of `main`:

```bash
cd mobile
npm ci
npx eas-cli@latest update --channel production --environment production --platform ios --upload-source-maps --message "What changed"
```

`--environment production` loads `HOME_SERVER_DOMAIN`, as a build does. `--upload-source-maps`
lets Expo Observe show an error from that update against the source files (see Expo Observe). An update carries its own
copy of the app config; published without the domain, that copy has no home server (no Face ID
sign-in), and its runtime version matches no build, so it reaches no one. `--platform ios` because there is no Android app.
`npx eas-cli@latest update:rollback` undoes the latest update.

**Seeing it on the phone.** The app checks for an update each time it starts from closed and
downloads it in the background, then runs it the next time it starts. Swipe Finances away in the
app switcher and open it, then do that once more.

## Expo Observe

Release builds report to [Expo Observe](https://docs.expo.dev/eas/observe/) (`expo-observe`), on the
Observe tab of the EAS project on expo.dev, or `npx eas-cli@latest observe:metrics-summary`,
`observe:routes` and `observe:errors` from `mobile/`. Debug builds and `npx expo start` send nothing.

- **Start-up.** Cold and warm launch, time to first render (`ObserveRoot` in `src/app/_layout.tsx`)
  and time to interactive, which is the first screen to call `useMarkInteractive`
  (`src/hooks/use-mark-interactive.ts`).
- **Each screen.** The Expo Router integration times every route's first and later renders. Time to
  interactive per route comes only from screens that call `useMarkInteractive`: those an app launch
  can open on (Home, the tab roots, Bills, sign-in, the lock screen, Add for Siri, the share sheet),
  each once the data it opens with has arrived. Call it in a new screen to time that one too.
- **Errors.** Uncaught JavaScript errors and native crashes are recorded on their own. An error a
  screen throws while drawing shows the crash screen (`src/components/crash-screen.tsx`, with Try
  again) instead of closing the app. Builds upload their source maps and dSYMs (`uploadSourceMaps`,
  `ios.uploadDebugSymbols` in `eas.json`), so stack traces name the source files.
- **What leaves the phone.** Timings with the route's pattern (`/(tabs)/(home)/accounts/[id]`), its
  params, the device model and OS, and the host of the slowest request at launch (the server's
  domain). Params that carry the person's data (titles, amounts, names, merchants, receipt files)
  are listed in `PRIVATE_ROUTE_PARAMS` in `src/app/_layout.tsx` and are dropped, with the screen's
  address. A new route param like those goes on that list.

`expo-observe` is native code, so adding or upgrading it needs a new build, not an update.
