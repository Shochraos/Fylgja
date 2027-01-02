# API

`backend/openapi/openapi.json` describes every route, its answers and the names of its request fields. Many request fields and query parameters have no type or limit there. This guide adds them, and the rules that the OpenAPI file does not state.

- **Before your first request:** [conventions](#conventions), [users and sign-in](#users-and-sign-in), [the typed client](#openapi-and-the-typed-client).
- **Routes:** [sign-in](#setup-and-sign-in-routes), [your user](#your-user), [preferences and page options](#preferences-and-page-options), [bank logins](#bank-logins), [accounts and depots](#accounts-and-depots), [net worth and balances](#net-worth-and-balances), [transactions and export](#transactions-and-export), [categories and spending](#categories-and-spending), [manual banks and accounts](#manual-banks-and-accounts), [forecast](#forecast), [savings goals](#savings-goals), [shares](#shares), [admin only](#admin-only).
- **Rules behind several routes:** [sharing](#sharing), [automatic goal tags](#automatic-goal-tags), [automatic categories](#automatic-categories), [the model behind the cash forecast](#cash-forecast).
- **Lookup:** [reasons](#reasons), [headers and access log](#security-headers-and-access-log).

## Conventions

### Requests

- All routes are under `/api/`. They answer with JSON, or with `204` and no body. The exceptions are:
  - `GET /api/profile/photo`, which answers the image itself;
  - `GET /api/export/bookings`, which answers a CSV file;
  - `POST /api/categories/sorting/run`, `POST /api/forecast/model/run` and `POST /api/goals/:id/match`, which answer `202` and no body;
  - `GET /api/auth/oidc/start` and `GET /api/auth/oidc/callback`, which redirect the browser.
- Every `POST`, `PUT`, `PATCH` and `DELETE` request must send `Content-Type: application/json` and an `Origin` header equal to `PUBLIC_URL`. This also holds for writes without a body.
- Without a public URL, the `Host` header of such a request must be `localhost:<port>` or `127.0.0.1:<port>`, and the `Origin` must be `http://` followed by that same `Host`, for example `http://localhost:8080`.
- A request body may hold up to 64 KiB. The photo upload and the import take up to 3 MiB.
- When a query parameter appears more than once, the API uses its first value; only the OIDC callback refuses a repeated one. The array types that the OpenAPI description and the typed client allow for query parameters carry no meaning.

### Values

- **Amounts** are strings of minor units with a currency, for example `"amountMinor": "-1234", "currency": "EUR"`.
- **Dates** use the form `YYYY-MM-DD` and months the form `YYYY-MM`, from `2000-01` to `2099-12`.
- **Account lists** in an `accounts` parameter are 1 to 20 comma-separated account IDs.

### Refusals that many routes share

A failure answers `{ "error": "<reason>" }`. [Reasons](#reasons) explains every code. The entry of a route lists only the reasons beyond these:

| Reason | Which routes |
| --- | --- |
| `signInRequired` | Every route that needs a session. |
| `passwordChangeRequired` | The same routes, while you must change a temporary password. `GET /api/auth/me`, `POST /api/auth/password` and `POST /api/auth/logout` still work then. |
| `adminRequired` | The [admin routes](#admin-only). |
| `originRejected` | Every write. |
| `internalError` | Every route, when the server fails unexpectedly. |
| `invalidRequest` | Every write with a wrong content type or body, and every read with a wrong query parameter. |

An item that does not exist, an item you have no access to and a change to an item you only view all answer `notFound`.

Two more reasons mean the same on every route that lists them:

- `runInProgress`: a run or another change of the bank login is in progress on this server.
- `syncRunning`: something else holds the lock of the bank login or the account in the database.

## Users and sign-in

The app has users with their own data. Other users cannot see your bank logins, accounts, depots or manual accounts, unless you share an account, a depot or a manual account with them as described in [Sharing](#sharing).

### Setup and sessions

The web app has pages for the first-run setup, sign-in, registration and changing the password. Create the first admin right after the first start; the setup works only while no user exists.

- **Username:** 3 to 64 characters from lower-case letters, digits, `.`, `_` and `-`. The server trims it and saves it in lower case.
- **Password:** 12 to 256 characters.
- **Session:** sign-in uses the `fylgja_session` cookie. A session ends after 7 days without use and at the latest after 30 days.
- **Failed sign-ins:** after 5 of them for one username from one address within 15 minutes, further attempts for that username from that address wait until the 15 minutes have passed. A wrong current password, given to change the password or to link an OIDC identity, counts towards the same limit. IPv6 addresses count by their /64 network.
- **At most eight setup, sign-in and registration requests** are handled at a time. A further one answers `tooManyAttempts` at once and can be sent again.

### Registration

Registration starts switched off, and it stays closed until the first admin exists. An admin switches it on or off under Administration → Instance settings or with `PUT /api/admin/settings`.

- **While it is on,** anyone who can reach the app can create a local user with `POST /api/auth/register`, and a sign-in through OIDC creates a user for an unknown identity.
- **While it is off,** only existing users can sign in.

### OIDC

To let users sign in through an OpenID Connect provider:

1. Set [`PUBLIC_URL`](deployment.md#settings-in-env), which OIDC needs.
2. Register the app with the provider. The redirect URI is `<PUBLIC_URL>/api/auth/oidc/callback`, for example `https://finance.example.internal/api/auth/oidc/callback`. Once `PUBLIC_URL` is set, Administration → Instance settings shows it too.
3. As an admin, save the issuer URL, client ID, client secret and the provider name, which the sign-in button shows, under Administration → Instance settings or with `PUT /api/admin/settings`. The server saves them only after it has read the provider's discovery document.

An existing user links their provider identity while signed in with `POST /api/auth/oidc/link`. The app never links an identity to a user by email address.

### What admins can do

Admins manage users under Administration → Users or with the routes under [Admin only](#admin-only). They can:

- make a user an admin or take that role away, their own included;
- disable and enable users; disabling ends their sessions;
- reset a user's password, which ends their sessions: the answer shows a temporary password once, and the user must change it at the next sign-in;
- delete a user together with every bank login they hold and every account, depot and manual account they own. An account that another user co-owns [stays with that user](#joint-accounts-and-their-bank-login).

At least one enabled admin always remains, and admins cannot disable or delete themselves.

## Routes

Each route lists its parts in the same order: the request, the answer, the rules and the refusals. A part that has nothing to add is left out. A request without a body or parameters has no Request line, and a write that takes no body says so.

### Setup and sign-in routes

These routes need no session.

#### `GET /api/health`

- **Answer:** `{ "ok": true }`.

#### `GET /api/setup`

- **Answer:** `{ "needed" }`, which says whether the first admin is still missing.

#### `POST /api/setup`

Creates the first admin and signs in.

- **Request:** `{ "username", "password", "displayName"? }`.
- **Answer:** `201` with `{ "user" }`.
- **Refusals:** `setupClosed`, `usernameInvalid`, `passwordInvalid`, `displayNameInvalid`, `tooManyAttempts`.

#### `GET /api/auth/options`

- **Answer:** `{ "registration", "oidc" }`: whether registration and OIDC are available. `oidc` holds the `label` of the sign-in button, or is `null`.

#### `POST /api/auth/login`

- **Request:** `{ "username", "password" }`.
- **Answer:** `{ "user" }`.
- **Refusals:** `credentialsRejected`, `accountDisabled`, `tooManyAttempts`.

#### `POST /api/auth/register`

Creates a local user and signs in.

- **Request:** `{ "username", "password", "displayName"? }`.
- **Answer:** `201` with `{ "user" }`.
- **Refusals:** `registrationClosed`, `usernameInvalid`, `usernameTaken`, `passwordInvalid`, `displayNameInvalid`, `tooManyAttempts`.

#### `GET /api/auth/oidc/start` and `GET /api/auth/oidc/callback`

Sign in through the OIDC provider. Open the first one in the browser; the provider sends the browser back to the second, which also finishes [linking an identity](#post-apiauthoidclink).

- **Answer:** `302` to the provider or to `/`. A failure is no JSON answer here; it sends the browser to `/?error=<reason>`.

### Your user

#### `GET /api/auth/me`

- **Answer:** `{ "user", "hasPhoto", "preferences" }`. `hasPhoto` says whether you uploaded a profile photo, and `preferences` holds all seven [preferences](#preferences-and-page-options), stored or default.
- **Rules:** the `user` here and in the answers of setup, sign-in, registration and `PATCH /api/profile` also shows `passwordChangedAt`, the time of the last password change. It is `null` when the user has no password or the time is unknown.

#### `POST /api/auth/logout`

Signs you out.

- **Request:** no body.
- **Answer:** `204`.

#### `POST /api/auth/password`

Changes your password and ends all your other sessions.

- **Request:** `{ "current"?, "next" }`. `current` is the present password. A user without a password does not need it, nor does a user whose password an admin reset.
- **Answer:** `204`.
- **Refusals:** `currentPasswordRejected`, `passwordInvalid`, `tooManyAttempts`.

#### `POST /api/auth/oidc/link`

Starts linking your OIDC identity.

- **Request:** `{ "current"? }`, the present password. A user without a password sends `{}`.
- **Answer:** `{ "url" }`, the provider address to open in the browser.
- **Refusals:** `currentPasswordRejected` for a wrong or missing password, which counts like a failed sign-in; `tooManyAttempts`, `oidcNotConfigured`, `oidcDiscoveryFailed`.

#### `DELETE /api/auth/oidc/link`

Unlinks the identity.

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `lastSignInMethod`.

#### `PATCH /api/profile`

Changes your display name.

- **Request:** `{ "displayName" }`, under the rules of registration.
- **Answer:** `{ "user" }`.
- **Refusals:** `displayNameInvalid`.

#### `GET /api/profile/photo`

- **Answer:** your photo with its content type and `Content-Disposition: inline`. Nobody can read another user's photo.
- **Refusals:** `notFound` when you have none.

#### `PUT /api/profile/photo`

Saves your profile photo.

- **Request:** `{ "contentType", "data" }`.
  - `contentType` is `image/png` or `image/jpeg` and must match the image.
  - `data` is the image as standard base64 with padding, without a `data:` prefix, line breaks or spaces.
  - The image holds 1 to 2,097,152 bytes. The whole request body may hold up to 3 MiB instead of the usual 64 KiB.
- **Answer:** `204`.
- **Rules:** the image is stored as uploaded, metadata included.
- **Refusals:** `photoInvalid`, `photoTooLarge`.

#### `DELETE /api/profile/photo`

- **Request:** no body.
- **Answer:** `204`, also when there was no photo.

### Preferences and page options

| Preference | Values | Default |
| --- | --- | --- |
| `locale` | `en-DE`, `en-GB`, `en-US`, `de-DE` | `en-DE` |
| `weekStart` | `monday`, `sunday` | `monday` |
| `theme` | `system`, `light`, `dark` | `system` |
| `colourScheme` | `mono`, `kanagawa`, `catppuccin`, `nord`, `gruvbox`, `rose-pine`, `petrol` | `mono` |
| `startPage` | `dashboard`, `categories`, `forecast` | `dashboard` |
| `hideAmounts` | `true`, `false` | `false` |
| `compactTables` | `true`, `false` | `false` |

#### `PATCH /api/preferences`

- **Request:** one or more of the seven preferences, for example `{ "theme": "dark" }`. Fields you leave out keep their values.
- **Answer:** `{ "preferences" }` with all seven.
- **Refusals:** `preferencesInvalid`.

#### `GET /api/preferences/views/:page`

- **Request:** `:page` is `dashboard`, `categories` or `forecast`.
- **Answer:** `{ "options", "defaultLayout" }`: the saved [view options](#view-options) of the page and its default [card layout](#card-layout).
- **Rules:** a field that is missing or no longer valid comes back at its default.
- **Refusals:** `notFound` for any other page.

#### `PUT /api/preferences/views/:page`

Replaces the view options of the page.

- **Request:** the whole object with every field of the page.
- **Answer:** `{ "options" }` as saved.
- **Refusals:** `viewOptionsInvalid`; `notFound` for another page, for a trend account you cannot see, and for a card on an account you do not own, a depot you cannot see or a category that is not yours or is the built-in Transfer.

#### `DELETE /api/preferences/views/:page`

Resets the page to its defaults.

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound` for any other page.

#### View options

Every page has `panelOpen` (`true` by default) and `layout` (`null` by default, see [Card layout](#card-layout)). The other fields are:

| Page | Field | Values | Default |
| --- | --- | --- | --- |
| `dashboard` | `showProjection`, `shadeWeekends`, `countInvestments`, `subtractCreditCards` | `true`, `false` | `true` |
| `dashboard` | `showPreviousMonth` | `true`, `false` | `false` |
| `dashboard` | `history` | `6m`, `12m`, `24m` or `all`, which means 36 months | `12m` |
| `dashboard` | `trendAccounts` | `null` for the owned checking accounts, as in `GET /api/cash-balance`, or 1 to 20 IDs of accounts you can see, all in one currency | `null` |
| `categories` | `groupSmallShares` | `true`, `false` | `true` |
| `categories` | `includePending` | `true`, `false` | `false` |
| `forecast` | `horizon` | The months the forecast lists after the current one, a whole number from 1 to 36 | `12` |
| `forecast` | `calendarEntries` | The booked entries the calendar shows: `recurring` or `all` | `recurring` |

- `trendAccounts` are saved lowercased and once each. A read leaves out accounts you can no longer see, and answers `null` when none is left. A write that changes them starts a run of the [cash forecast](#when-the-model-runs) while the model is enabled.
- A `compareLastMonth` that Fylgja 1.0 saved is ignored.

#### Card layout

`layout` is `null` for the page's default layout, which `defaultLayout` gives. A page whose layout was never edited keeps `null` and follows later changes of the default. Otherwise it is `{ "cards", "narrow" }`:

- `cards` holds up to 24 cards. The page shows only the cards in `cards`.
- `narrow` lists the same ids once each in their one-column order.

| Field of a card | Values |
| --- | --- |
| `id` | 1 to 40 of `a-z`, `0-9` and `-`, unique on the page. |
| `type` | A type the page has, see below. |
| `x` | The column, 0 to 9. |
| `y` | The row slot, 0 to 23: an order rather than a height. |
| `w` | The width in columns, 1 to 10. `x + w` is at most 10. |
| `step` | The size of a card that follows its content, 0 to 2: how many entries it shows or how high its chart is. |
| `h` | Optional: the height in rows, 1 to 300. |
| `account`, `depot`, `category` | Only on a card of that type: the ID of the item it shows, saved lowercased. |

| Page | Card types |
| --- | --- |
| `dashboard` | `cashBalance`, `netWorth`, `banks`, `comingUp`, `recentTransactions`, `account`, `depot`, `monthSpending`, `category`, `toSort`, `netWorthForecast` |
| `categories` | `spendingCharts`, `transactions` |
| `forecast` | `summary`, `months`, `calendar` |

- A card with `h` is `h` rows high where the page has ten columns, whatever it shows. Without `h`, and always in one column, a card is as high as what it shows at `step`. A row is as high as the gap between cards. Layouts that Fylgja 1.1 saved have no `h`.
- Two cards in the same row slot may not share a column.
- Each type shows at most once, except `account`, `depot` and `category`: up to 10 cards of each, every one on a different item.
- `account` takes a bank account you own, `depot` a depot you can see and `category` one of your own categories, but not the built-in Transfer.
- A card on any other account, depot or category answers `notFound`, and so does one on Transfer. Anything else that breaks these rules answers `viewOptionsInvalid`.

A read repairs what no longer fits:

- It leaves out cards of a type the page no longer has, and cards on an account you no longer own, a depot you can no longer see or a category that no longer exists, from `cards` and `narrow` alike.
- It reads a stored layout that is no longer valid as `null`.
- Options that Fylgja 1.0 saved with `sections` read as the default dashboard layout without Recent transactions or Coming up where 1.0 had switched them off. A write with `sections` answers `viewOptionsInvalid`.

### Bank logins

Every signed-in user can list and add bank logins. Only the holder of a login can use the routes with its `:id`; everyone else gets `notFound`. [Banking and sync](banking-and-sync.md) walks through the tasks and explains the [state of a login](banking-and-sync.md#state-of-a-bank-login) and the [run results](banking-and-sync.md#run-results).

#### `GET /api/bank-logins`

- **Answer:** `{ "logins" }`, your bank logins, each as in `GET /api/bank-logins/:id`.

#### `GET /api/bank-logins/:id`

- **Answer:** the login with its current run, its last run, its online banking sign-in state `webSignIn`, its automatic sync `"sync": { "enabled", "time" }` and its tracked accounts and depots. The username and PIN never appear.
- **Refusals:** `notFound`.

#### `POST /api/bank-logins`

Adds a bank login.

- **Request:** `{ "bank": "ing", "label", "username", "pin", "sync"? }`. `sync` needs both fields: `enabled`, and `time` as a daily time `HH:MM` from `00:00` to `23:59` in Europe/Berlin wall time. Without it the login starts with `{ "enabled": false, "time": "06:00" }`.
- **Answer:** `201` with the login.
- **Rules:** the server stores the username and PIN sealed and never returns them. A user holds at most 20 bank logins.
- **Refusals:** `bankUnsupported`, `labelInvalid`, `credentialsInvalid`, `loginDuplicate`, `loginLimitReached`.

#### `PATCH /api/bank-logins/:id`

Renames the login, changes its automatic sync, or both.

- **Request:** `{ "label"?, "sync"? }` with at least one of the two. `sync` is `{ "enabled"?, "time"? }` with at least one of its fields. A field you leave out stays as it is.
- **Answer:** `200` with the login.
- **Refusals:** `notFound`, `labelInvalid`. A `sync` with a wrong or extra field, one that is not an object and a body with neither `label` nor `sync` answer `invalidRequest`.

#### `PUT /api/bank-logins/:id/credentials`

Replaces the username and PIN and lifts an authentication halt.

- **Request:** `{ "username", "pin" }`.
- **Answer:** `204`.
- **Refusals:** `notFound`, `credentialsInvalid`, `loginDuplicate`, `runInProgress`, `syncRunning`.

#### `DELETE /api/bank-logins/:id`

Deletes the login with its depots and its accounts and their history, except accounts that another user co-owns. [Delete a bank login](banking-and-sync.md#delete-a-bank-login) lists what goes.

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound`, `runInProgress`, `syncRunning`.

#### `POST /api/bank-logins/:id/listing` and `POST /api/bank-logins/:id/sync`

Start a listing or a sync in the background.

- **Request:** no body.
- **Answer:** `202` with the login. Poll `GET /api/bank-logins/:id` until `run` is `null`.
- **Refusals:** `notFound`, `runInProgress`.

#### `GET /api/bank-logins/:id/listing`

Shows the accounts and depots of the last listing.

- **Answer:** `{ "listedAt", "entries" }`. Before the first listing it is `{ "listedAt": null, "entries": [] }`. Each entry shows its IBAN or depot number, its currency, the kind the bank gave (`bankKind`), whether the app supports it and whether you already track it.
- **Rules:** an entry counts as tracked when you own an account with that IBAN that a bank login syncs, or own a depot with that number.
- **Refusals:** `notFound`.

#### `POST /api/bank-logins/:id/accounts`

Tracks an account of the last listing.

- **Request:** `{ "iban", "displayName", "kind"? }`. `kind` is `checking`, `savings` or `creditCard`. For a new account it is required when the bank gave none, and ING gives none today.
- **Answer:** `201` with `{ "id" }`.
- **Rules:**
  - A login holds at most 10 accounts.
  - The next sync reads a newly tracked account from 88 days before today, one day inside ING's 90-day lookback, which counts today.
  - If you own an account with that IBAN and bank code that no bank login syncs any more, tracking [attaches that account](#sync-a-detached-account-again) instead of adding a new one.
- **Refusals:** `notFound`, `notInListing`, `entryUnsupported`, `kindRequired`, `kindInvalid`, `displayNameInvalid`, `alreadyTracked`, `trackLimitReached`, `runInProgress`, `syncRunning`.

#### `POST /api/bank-logins/:id/depots`

Tracks a depot of the last listing.

- **Request:** `{ "depotNumber", "displayName" }`.
- **Answer:** `201` with `{ "id" }`.
- **Rules:** a login holds at most 10 depots.
- **Refusals:** `notFound`, `notInListing`, `entryUnsupported`, `displayNameInvalid`, `alreadyTracked`, `trackLimitReached`, `runInProgress`, `syncRunning`.

#### `POST /api/bank-logins/:id/web-sign-in`

This is Done: it confirms that you signed in to ING online banking, restarts the 90-day timer in `webSignIn` and lifts an authentication halt.

- **Request:** no body.
- **Answer:** `200` with the login.
- **Refusals:** `notFound`, `runInProgress`, `syncRunning`.

#### `POST /api/bank-logins/:id/recover`

Closes an interrupted run. The login then stays halted until you sign in at ing.de and press Done with [`POST /api/bank-logins/:id/web-sign-in`](#post-apibank-loginsidweb-sign-in), or save the username and PIN again. [Interrupted runs](banking-and-sync.md#interrupted-runs) gives the steps.

- **Request:** no body.
- **Answer:** `{ "result" }`, `recovered` or `notNeeded`.
- **Refusals:** `notFound`, `runInProgress`, `syncRunning`, `recoveryFailed`.

### Accounts and depots

#### `GET /api/accounts`

Lists the accounts and depots you can see.

- **Answer:** `{ "items" }`. Every item shows:

  | Field | Meaning |
  | --- | --- |
  | `displayName` | The name, or the internal key until you name the item. |
  | `role` | `owner` or `viewer`. |
  | `sharedBy` | `{ "username", "displayName" }` of the user who shared the item with you, or `null` for an item you track yourself or whose sharer was deleted. |
  | `synced` | `false` for an account that no bank login syncs any more, and always `true` for a depot. |
  | `loginId` | The ID of the bank login that syncs the item, but only when you hold that login; otherwise `null`. |
  | `accountKind` | Accounts only: `checking`, `savings`, `creditCard` or `null`. |

#### `GET /api/accounts/:id/bookings`

- **Request:** `from` and `to` (each optional, both included), `limit` (1 to 500, default 100) and `cursor`, the `nextCursor` of the page before. A `from` after `to` answers `invalidRequest`.
- **Answer:** `{ "bookings", "nextCursor" }`, the booked bookings, newest first. `nextCursor` is `null` on the last page. Each shows your `categoryId`, which is `null` when the booking has none or you only view the account.
- **Refusals:** `notFound`.

#### `GET /api/accounts/:id/pending`

- **Answer:** `{ "pending" }`, the pending entries of the last read.
- **Refusals:** `notFound`.

#### `GET /api/accounts/:id/balances`

- **Request:** `from` and `to` (each optional, both included), compared with the UTC day of `observedAt`. A `from` after `to` answers `invalidRequest`.
- **Answer:** `{ "balances" }`, the booked balances, oldest first.
- **Refusals:** `notFound`.

#### `GET /api/accounts/:id/runs`

- **Request:** `limit` (1 to 100, default 20).
- **Answer:** `{ "runs" }`, the recent runs, newest first. An import has `kind` `import`, a sync `sync`.
- **Refusals:** `notFound`.

#### `PATCH /api/accounts/:id`

Renames an account or sets its kind. The new name or kind shows for everyone with access.

- **Request:** `{ "displayName"?, "kind"? }`.
- **Answer:** `204`.
- **Rules:** only an owner may change an account, so co-owners may.
- **Refusals:** `notFound` for viewers and everyone else, admins included; `displayNameInvalid`, `kindInvalid`.

#### `DELETE /api/accounts/:id`

Removes an account for you.

- **Request:** no body.
- **Answer:** `204`.
- **Rules:**
  - While another user co-owns the account, only your access, your categories, category suggestions and goal tags on its bookings, and your choices on its monthly payments go. Your goals on it lose their account. If your bank login syncs the account, it is also [detached from that login](#joint-accounts-and-their-bank-login).
  - The last owner's call deletes the account with all of its bookings, balances and runs, for its viewers too.
  - Either way your stored [cash forecast](#where-your-balances-go) goes too.
- **Refusals:** `notFound` for viewers and everyone else, admins included; `runInProgress`, `syncRunning`.

#### `POST /api/accounts/:id/import`

Imports your bank's export file of an account that a bank login you hold syncs. Only ING account CSV exports are read. [Import rules](banking-and-sync.md#import-rules) says what the server stores and where the file must end.

- **Request:** `{ "file" }`, the raw file as standard base64 with padding, at most 2 MiB (2,097,152 bytes) once decoded. The whole request body may hold up to 3 MiB.
- **Answer:** `200` with `{ "added", "skipped", "from", "to" }`: the bookings added, the file rows not stored, and the first and last day stored. Both days are `null` when nothing was stored, as when the same file comes again.
- **Refusals:** `notFound` for everyone who does not hold the login, `importFormatUnsupported`, `importTooLarge`, `importUnreadable`, `importAccountMismatch`, `importCurrencyMismatch`, `importGap`, `importBalanceMismatch`, `importFailed`, `runInProgress`, `syncRunning`. A request body over 3 MiB answers `invalidRequest`.

#### `GET /api/depots/:id/statements`

- **Request:** `limit` (1 to 100, default 20).
- **Answer:** `{ "statements" }`, the saved snapshots of the depot, newest first.
- **Refusals:** `notFound`.

#### `GET /api/depots/:id/statements/:statementId` and `GET /api/depots/:id/latest`

- **Answer:** `{ "statement", "holdings" }`, one snapshot with its holdings. `latest` shows the newest one, or `"statement": null` without holdings before the first.
- **Refusals:** `notFound`.

#### `PATCH /api/depots/:id`

Renames a depot for everyone with access.

- **Request:** `{ "displayName"? }`.
- **Answer:** `204`.
- **Refusals:** `notFound` unless you own it; `displayNameInvalid`.

#### `DELETE /api/depots/:id`

Stops tracking a depot and deletes its snapshots, for its viewers too.

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound` unless you own it; `runInProgress`, `syncRunning`.

### Net worth and balances

#### `GET /api/overview`

Groups your items by bank login and sums your net worth.

- **Request:** `investments` and `liabilities`, each `true` (default) or `false`. `false` leaves that bucket out of the totals, the split and the subtotals; its items stay listed with `counted: false`.
- **Answer:** `{ "banks", "shared", "manual", "netWorth" }`, as the tables below describe. A missing figure is `null`, never zero.

The groups:

| Group | What it holds |
| --- | --- |
| `banks`, per bank login you hold | The login state as in `GET /api/bank-logins/:id` without its `accounts` and `depots` lists, `lastCompleteSync` (the oldest last complete sync among its items, `null` when one of them never synced or the group has no items), `subtotals` per currency and its `items`. |
| `banks`, for a login of yours that the bank login list leaves out, such as one of a bank the app does not support | `{ "id", "login": null, "lastCompleteSync", "subtotals", "items" }`. |
| `banks`, per bank code, for items you own that no bank login of yours syncs | `{ "id": null, "login": null, "bankCode", "lastCompleteSync", "subtotals", "items" }`, after the login groups. Examples are a joint account that another user syncs and an account that no login syncs any more. |
| `shared`, per user who shared items with you | `{ "sharedBy", "items" }` for the accounts, depots and manual accounts you only view, ordered by username, with `"sharedBy": null` (a deleted sharer) last. They never count. |
| `manual`, per manual bank | `bank` as `{ "id", "name" }`, `lastEntryDay` (the newest entry day in the group, `null` without entries), `subtotals` and `items`. The banks stand in creation order, those without accounts included. When you have accounts under no listed bank, one group with `"bank": null` follows. |

The items:

| Item | Fields |
| --- | --- |
| Every item | `role` and `sharedBy` as in `GET /api/accounts`. |
| Account and depot | `lastCompleteSync`, `null` before the first one. |
| Account | `balance`, the booked balance the bank gave at its last read (it includes that day's bookings), with `observedAt`; `afterPending`, that balance plus every pending entry stored at its last read whatever the entry's date (`null` when it has none or no bank login syncs the account); `monthChange` since the end of last month; `through`; `coveredFrom`, the first day of the fully read range that ends at `through` (`null` before its first read); `synced` as in `GET /api/accounts`. |
| Depot | `value` with `statementDate`, `paidIn`, `gain` and `monthChange`. |
| Manual account | `accountKind`; `balance` from its newest entry with that entry's `day`; `paidIn` and `gain` for `securities` only; `monthChange`, which counts an unchanged balance as zero. |

`netWorth` is `{ "totals", "missing", "changeMissing" }`. `totals` has one entry per currency:

| Field | Meaning |
| --- | --- |
| `total` | The sum of every counted item. All items you own count, manual accounts like your own bank accounts, so the bank and manual subtotals add up to it. |
| `afterPending` | The total plus the pending entries of the counted accounts in that currency, `null` when none of them has any. |
| `changeSinceMonthEnd` | The change since the end of last month. |
| `split` | The total by `cash`, `savings`, `investments`, `liabilities` and `other`. |

The two lists hold item IDs:

- `missing`: counted items without a current figure.
- `changeMissing`: counted items without a figure now or at the last month end, or a depot not read since then.

#### `GET /api/net-worth/history`

- **Request:** `months` (1 to 36, default 12), and `investments` and `liabilities` as for the overview.
- **Answer:** `{ "points": [{ "day", "totals": [{ "currency", "amountMinor" }], "missing" }] }`: the net worth at the end of each of the last `months` months, oldest first, and today as the last point.
- **Rules:** a counted item without a figure for a point is listed in `missing`:

  | Item | At a month end | Today |
  | --- | --- | --- |
  | Account | The day lies outside the days that its syncs and imports cover without a gap. | It has no current balance. |
  | Depot | Its newest statement from that day or the 6 days before is missing or has no value. | Its newest statement is missing or has no value. |
  | Manual account | It has no entry on or before that day. | It has no entries. |

#### `GET /api/cash-balance`

The summed end-of-day balance of the chosen accounts.

- **Request:** `month` (default the current month) and `accounts`, which defaults to your own checking accounts.
- **Answer:** `{ "month", "currency", "days", "previousDays", "current" }`.
  - `days` has each day of `month`, and `previousDays` each day of the month before. A day is `null` when any chosen account has no balance for it.
  - `current` is the sum of the current balances with the oldest `observedAt`, or `null` when any chosen account has no current balance.
  - `afterPendingMinor` of `current` adds the pending entries of those accounts that a bank login syncs, and is `null` when none of them has any. `days` and `previousDays` never include pending entries.
  - With no account chosen, `currency`, `current` and every day are `null`.
- **Refusals:** `notFound` for an account ID you cannot read. Accounts in more than one currency answer `invalidRequest`.

### Transactions and export

#### `GET /api/transactions`

Lists the booked and pending entries of the accounts you own or co-own, one page at a time. Accounts you only view and manual accounts are left out.

- **Request:**

  | Parameter | Values |
  | --- | --- |
  | `from`, `to` | Both or neither, both included, at most 366 days. Without them every day counts. |
  | `accounts` | Accounts you own or co-own. Without it every such account counts. |
  | `search` | 1 to 100 characters after trimming. Keeps the entries whose description contains it, ignoring case and taking `%`, `_` and `\` literally. An entry without a description never matches. |
  | `filter` | `all` (default), `uncategorized` (booked entries without a category; Transfer counts as a category), `automatic` (booked entries whose category the app set) or `pending`. |
  | `sort` | `newest` (default) or `oldest`. |
  | `limit` | 1 to 50, default 10. |
  | `page` | 1 to 10000, default 1. A page past the end answers an empty `transactions`. |

- **Answer:** `{ "transactions": [...], "uncategorized", "counts": { "all", "uncategorized", "automatic", "pending" } }`.
  - A booked entry is `{ "kind": "booked", "account": { "id", "displayName" }, "id", "bookingDate", "valueDate", "amountMinor", "currency", "description", "counterparty", "bankReference", "categoryId", "categorySource", "suggestedCategoryId", "goal" }`.
    - `counterparty` is the name of the other party, or `null` when it is unknown. Bookings read before the app stored names have none.
    - `bankReference` is the reference the bank gave the booking, or `null`.
    - `categoryId` is your own category or `null`.
    - `categorySource` says who set it: `user`, or `payee` or `model` for an [automatic category](#automatic-categories). It is `null` without a category.
    - `suggestedCategoryId` is the category the app suggests, or `null`. It is always `null` while the booking has a category.
    - `goal` is the savings goal it is tagged to as `{ "id", "source" }`, or `null`. `source` is `user`, or `model` or `rule` for an [automatic tag](#automatic-goal-tags).
  - A pending entry is `{ "kind": "pending", "account", "position", "bookingDate", "valueDate", "amountMinor", "currency", "description", "counterparty", "bankReference" }`. One of its two dates can be `null`, but not both. `counterparty` is always `null`, because the app stores none for a pending entry.
  - `counts` counts the entries of the period, accounts and search for each filter, whatever `filter`, `sort`, `page` and `limit` are. `all` includes pending entries.
  - `uncategorized` counts the booked bookings of every account you own or co-own from the current month in Europe/Berlin that have no category, whatever the other parameters are.
- **Rules:**
  - A booked entry's day is its booking date. A pending entry counts on today in Europe/Berlin, whatever its booking or value date, and the answer keeps both dates as the bank gave them. A period that does not hold today therefore lists no pending entry.
  - The pending entries of a [detached account](#joint-accounts-and-their-bank-login) are left out.
  - The order is by day. On the same day, pending entries come first for `newest`. Further ties list booked entries by descending booking ID and pending entries by account ID, then position. `oldest` is the exact reverse of `newest`.
- **Refusals:** `notFound` for an account ID you do not own.

#### `GET /api/export/bookings`

Downloads the booked bookings of every account you own or co-own. Accounts you only view, pending entries and manual accounts are left out.

- **Answer:** `fylgja-bookings-<YYYY-MM-DD>.csv`, named after today in Europe/Berlin, with `Content-Type: text/csv; charset=utf-8`. Without owned accounts the file holds the header row only.
- **Rules:**
  - The file is UTF-8 with a byte order mark, separates fields with commas, ends lines with CRLF and quotes every field.
  - Its columns are `account,iban,booking_date,value_date,amount,currency,description,bank_reference,category`.
  - `iban` is the full IBAN.
  - `amount` is a decimal with a point and as many places as the currency has: `-12.34` EUR, `1234` JPY, `1.234` KWD.
  - `category` is the name of your own category, or empty when the booking has none. Another owner's categories never appear.
  - A text field that starts with a tab, a carriage return or a line feed, or whose first non-whitespace character is `=`, `+`, `-`, `@` or their fullwidth forms `＝`, `＋`, `－`, `＠`, gets a leading `'`, so a spreadsheet does not run it as a formula.

### Categories and spending

Categories belong to you alone: co-owners of an account sort its bookings separately, and nobody else sees them.

#### `GET /api/categories`

- **Answer:** `{ "categories": [{ "id", "name", "hue", "builtIn" }] }`: the built-in Transfer (`"builtIn": "transfer"`) first, then your own by name.

#### `POST /api/categories`

- **Request:** `{ "name", "hue" }`.
  - `name` follows the rules of a display name and must differ from your other category names regardless of case. It cannot be `Transfer` or `Uncategorized`.
  - `hue` is a whole number from 0 to 359, the hue of the category's colour. The theme picks its lightness and chroma.
- **Answer:** `201` with `{ "id" }`.
- **Rules:** you hold at most 100 categories of your own.
- **Refusals:** `categoryNameInvalid`, `categoryNameTaken`, `colourInvalid`, `categoryLimitReached`.

#### `PATCH /api/categories/:id`

- **Request:** `{ "name"?, "hue"? }`, at least one of the two.
- **Answer:** `204`.
- **Refusals:** `notFound`, `categoryNameInvalid`, `categoryNameTaken`, `colourInvalid`; `categoryBuiltIn` for Transfer, which cannot be changed.

#### `DELETE /api/categories/:id`

Deletes the category with its suggestions and returns its bookings to Uncategorized.

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound`; `categoryBuiltIn` for Transfer, which cannot be deleted.

#### `PUT /api/categories/assignments`

Puts bookings into one of your categories.

- **Request:** `{ "bookings": ["<booking ID>", …], "categoryId", "source"? }` with 1 to 500 booking IDs, each counted even when repeated.
  - `"categoryId": null` returns the bookings to Uncategorized.
  - `source` puts an automatic category back, as an undo does: `payee` or `model`, the `categorySource` it had. It needs a `categoryId` (`invalidRequest` otherwise). Without `source` the category counts as your own choice.
- **Answer:** `204`.
- **Rules:**
  - The bookings must be on accounts you own. Pending entries cannot be categorised. Assignments survive every sync.
  - [What your own choice does](#what-your-own-choice-does) lists what happens to automatic categories and suggestions.
- **Refusals:** `notFound` when one booking or the category is not yours; nothing changes then.

#### `GET /api/categories/sorting`

Shows the switch for [automatic categories](#automatic-categories) and how your last run ended.

- **Answer:** `{ "enabled", "running", "failed", "ranAt", "model", "payees", "neededPayees", "set", "suggested" }`.
  - `enabled` is the switch, `true` until you change it.
  - `running` is `true` while one of your runs is in progress or waits.
  - `failed` is `true` after a run that ended with an error and stored nothing, until your next run ends.
  - `ranAt` is when your last run was stored, or `null` before the first. `set` and `suggested` are the numbers of bookings for which that run set or suggested a category.
  - `payees` counts the payees you have sorted yourself, up to `neededPayees`, the 20 that the model needs.
  - `model` says what the model could do. A run without a booking left to ask about keeps the last value, which is `null` at first:

    | `model` | Meaning |
    | --- | --- |
    | `notEnough` | The model did not run, because the payees it learns from are fewer than 20 or all in one category. |
    | `learning` | The model ran but was not sure enough to set or suggest anything. |
    | `suggests` | It was sure enough to suggest categories, but not to set them. |
    | `sets` | It was sure enough to set categories itself. |
    | `unavailable` | It did not answer, so only bookings of known payees were sorted. |

- **Rules:** the server keeps `running` and `failed` in memory, so a restart clears them.

#### `PATCH /api/categories/sorting`

Switches the sorting after a sync on or off.

- **Request:** `{ "enabled" }`, `true` or `false`.
- **Answer:** `204`.
- **Rules:** switching it off deletes your suggestions and keeps the automatic categories.

#### `POST /api/categories/sorting/run`

Sorts all your bookings without a category, also those of past months.

- **Request:** no body.
- **Answer:** `202` without a body. Poll `GET /api/categories/sorting` until `running` is `false`.
- **Rules:**
  - A request during another run queues one run behind it. Further requests add none until that one starts.
  - While sorting is switched off, the run still sets categories but stores no suggestions.

#### `GET /api/spending`

What your own accounts spent per category in a period, placed by booking date.

- **Request:**

  | Parameter | Values |
  | --- | --- |
  | `from`, `to` | Both required and both included, at most 366 days. |
  | `accounts` | Accounts you own. Without it the totals cover every account you own. |
  | `pending` | `false` (default) or `true`, which adds pending entries. |

- **Answer:** `{ "totals": [{ "currency", "categoryId", "pending", "spentMinor", "count" }], "uncategorizedIncome": [{ "currency", "pending", "incomeMinor", "count" }] }`.
  - `spentMinor` is the net outflow of a category, so a refund reduces it.
  - `"categoryId": null` is Uncategorized and counts only outgoing bookings.
  - `count` is the number of bookings, and with `pending=true` of pending entries, summed into the total; for Uncategorized only the outgoing ones.
  - `uncategorizedIncome` holds what Uncategorized leaves out: per currency and `pending`, the sum of incoming uncategorised bookings as a positive `incomeMinor`, and as `count` the number of those bookings with an amount above zero. It is sorted by currency with booked before pending, and it is always present, `[]` when nothing came in.
- **Rules:**
  - Transfer is left out everywhere, and so is a sum of zero. Categorised inflows stay in their category's net.
  - Totals are per currency and never converted.
  - With `pending=true`, outgoing pending entries are added as Uncategorized totals with `"pending": true`, and incoming ones to `uncategorizedIncome` with `"pending": true`.
  - A pending entry counts on today in Europe/Berlin, whatever its booking or value date, so only a period or month that holds today includes pending entries. Those of a [detached account](#joint-accounts-and-their-bank-login) are left out.
- **Refusals:** `notFound` for an account ID you do not own.

#### `GET /api/spending/monthly`

The same totals for each month of a range.

- **Request:** `from` and `to` as `YYYY-MM` (at most 36 months), and `accounts` and `pending` as for `GET /api/spending`.
- **Answer:** `{ "months": [{ "month", "totals" }] }` with every month of the range in order, an empty one with `"totals": []`. It has no `uncategorizedIncome`.
- **Refusals:** `notFound` for an account ID you do not own.

### Manual banks and accounts

A manual account holds balances that you enter yourself, for a bank the app cannot read.

#### `GET /api/manual-accounts`

- **Answer:** `{ "banks": [{ "id", "name" }], "accounts": [{ "id", "role", "sharedBy", "bankId", "displayName", "kind", "currency", "latest" }] }`: your manual banks and the manual accounts you own or view, each in creation order.
  - `role` and `sharedBy` are as in `GET /api/accounts`.
  - `bankId` is `null` for an account under no bank and for an account you only view.
  - `latest` is the newest entry as `{ "day", "amountMinor", "paidInMinor" }`, or `null` before the first one.

#### `POST /api/manual-banks`

- **Request:** `{ "name" }`, under the rules of a display name. Two banks may share a name.
- **Answer:** `201` with `{ "id" }`.
- **Rules:** you hold at most 20 manual banks.
- **Refusals:** `nameInvalid`, `manualLimitReached`.

#### `PATCH /api/manual-banks/:id`

- **Request:** `{ "name" }`.
- **Answer:** `204`.
- **Refusals:** `notFound`, `nameInvalid`.

#### `DELETE /api/manual-banks/:id`

Deletes the bank with its accounts and their entries.

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound`.

#### `PUT /api/manual-banks/:id/balances`

Saves the balances of several accounts of one manual bank for one day.

- **Request:** `{ "day", "entries": [{ "accountId", "amountMinor", "paidInMinor"? }] }` with 1 to 50 entries and each account at most once.
- **Answer:** `204`.
- **Rules:** it saves all of them or none. Amounts and days follow the rules of [one entry](#put-apimanual-accountsidentriesday).
- **Refusals:** `notFound`, also for an account outside that bank; `amountInvalid`, `dayInvalid`, `manualLimitReached`.

#### `POST /api/manual-accounts`

- **Request:** `{ "bankId"?, "displayName", "kind", "currency" }`.
  - `bankId` is the ID of one of your manual banks, or `null` or absent for no bank.
  - `kind` is `checking`, `savings`, `securities`, `creditCard` or `cash`.
  - `currency` is a code of three capital letters such as `EUR`.
- **Answer:** `201` with `{ "id" }`.
- **Rules:** you own at most 50 manual accounts.
- **Refusals:** `notFound`, `displayNameInvalid`, `kindInvalid`, `currencyInvalid`, `manualLimitReached`.

#### `PATCH /api/manual-accounts/:id`

- **Request:** `{ "displayName"?, "kind"? }`.
- **Answer:** `204`.
- **Refusals:** `notFound`, `displayNameInvalid`, `kindInvalid`.

#### `DELETE /api/manual-accounts/:id`

Deletes the account with its entries.

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound`.

#### `GET /api/manual-accounts/:id/entries`

- **Answer:** `{ "entries": [{ "day", "amountMinor", "paidInMinor" }] }`, every entry, newest first.
- **Refusals:** `notFound`.

#### `PUT /api/manual-accounts/:id/entries/:day`

Saves the balance on that day and replaces an entry of the same day.

- **Request:** `{ "amountMinor", "paidInMinor"? }`.
  - `amountMinor` is a string of minor units without leading zeros, `+` or `-0`, at most 10^15 in absolute value.
  - `paidInMinor`, the amount you paid in, follows the same rule and must not be negative. It is only taken for `securities`.
- **Answer:** `204`.
- **Rules:** the day must lie between 1900-01-01 and today in Europe/Berlin. An account holds at most 2000 entries.
- **Refusals:** `amountInvalid`; `dayInvalid` for a well-formed `:day` outside that range; `notFound`, also for a malformed `:id` or `:day`; `manualLimitReached`.

#### `DELETE /api/manual-accounts/:id/entries/:day`

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound`, also for a malformed `:id` or `:day`, for a day outside 1900-01-01 to today and for a day without an entry.

### Forecast

The rules compute the forecast from your booked history, your monthly payments, your planned events and your assumptions, with your data at the moment of the request. For up to 180 days, a ready-trained model makes the cash instead, when it has a forecast that fits: [Cash forecast](#cash-forecast).

- **Stored** are your planned events, your assumptions, your choices on monthly payments and the model's newest forecast of your cash. No answer of the rules is stored.
- **The rules always make** net worth, income, spending and investment growth, and the cash after the model's 180 days.

These rules hold for `GET /api/forecast`, `GET /api/forecast/days` and `GET /api/forecast/upcoming`:

- **Cash accounts** are the `accounts` you name, by default the checking accounts you own that a bank login syncs. An ID you cannot read answers `notFound`. An account you only view, an account no login syncs any more and accounts in more than one currency answer `invalidRequest`.
- **Currency:** the currency of the cash accounts is the forecast's. Bookings, items and planned events in other currencies are left out.
- **Complete month:** a month before the current one that every cash account was read through from its first to its last day.
- **History:** the newest run of complete months, at most 12. With fewer than 2, all three answer `{ "status": "notEnoughHistory", "completeMonths", "requiredMonths": 2 }`.
- **Income and spending** come from the booked entries of the accounts you own or co-own that a login syncs, each only in the months it was read through from the first to the last day, with your own categories and without Transfer. A category's net counts as income when positive and as spending when negative; an uncategorised inflow counts as income and an uncategorised outflow as spending.

#### `GET /api/forecast`

Forecasts your net worth and cash month by month.

- **Request:** `months` (1 to 36, default 12) and `accounts`; `investments` and `liabilities` count as in `GET /api/overview`.
- **Answer:** `{ "status": "ready", "currency", "today", "firstMonth", "start", "cash", "missing", "bases", "basis", "assumptions", "incomeMinor", "spendingMinor", "savedMinor", "months", "summary", "recurring", "plannedEvents" }`.
- **Refusals:** `notFound` for an account ID you cannot read.

| Field | Meaning |
| --- | --- |
| `firstMonth` | `YYYY-MM`: the month of the earliest day from which a cash account was read without a gap, and the earliest month `GET /api/forecast/days` takes. |
| `start` | `{ "netWorthMinor", "cashMinor", "investmentsMinor" }`: today's net worth in the forecast currency as the overview counts it, the cash accounts' current balance and the investments, `"0"` with `investments=false`. |
| `cash` | What makes the cash after today, the model or the rules, see below. |
| `missing` | The IDs of items in the forecast currency without an amount, which `start` leaves out. |
| `bases` | `lastMonth`, `3m` and `12m` as `{ "basis", "available", "incomeMinor", "spendingMinor" }`: the averages over the newest 1, 3 or 12 history months, `null` with fewer months. |
| `basis` | The one used: the average that your `spendingBasis` names, or the longest available one when that is `automatic` or not available. |
| `incomeMinor` | The basis income. While the rules make the cash, your `monthlyIncomeMinor` replaces it. |
| `spendingMinor`, `savedMinor` | The basis spending, and income minus spending. |
| `months` | The current month (`"current": true`, from today to its end) and the next `months` months, see below. |
| `summary` | `{ "netWorthMinor", "changeMinor", "lowMinor", "highMinor", "savedPerMonthMinor", "investmentGrowthMinor", "lowestCash" }` at the last month's end, with the lowest cash day of the whole forecast. |
| `recurring` | The monthly entries found, the dismissed ones too, see below. |
| `plannedEvents` | Your planned events, as in `GET /api/forecast/events`. |

`cash` has the `method` `model` or `rules`. With `rules`, it holds only a `reason`:

| `reason` | Why the rules make the cash |
| --- | --- |
| `off` | An admin has switched the model off, or the server has no Python interpreter for it. |
| `basisChosen` | Your `spendingBasis` is not `automatic`. |
| `none` | There is no stored forecast that [fits](#when-the-model-makes-the-cash). |

With `model`, it holds these fields:

| Field | Meaning |
| --- | --- |
| `model` | The model and the start of its revision, for example `chronos-3-mini@beab35ff`. |
| `madeAt` | When the forecast was made. |
| `through` | The last day of the balances that the model read. |
| `until` | The last day that the model forecasts, 180 days after `through`. |
| `historyMonths` | The length of the balances that the model read, in months, rounded. |
| `accuracy` | `{ "forecasts", "averageMissMinor" }`: the [average miss](#how-accurate-it-is) and the number of replayed forecasts behind it, 1 to 6. It is `null` when the model read fewer than 90 days. |

Each of the `months`:

| Field | Meaning |
| --- | --- |
| `month`, `current` | The month, and whether it is the current one. |
| `netWorthMinor`, `changeMinor` | The net worth at the month end and its change over the month. |
| `lowMinor`, `highMinor` | A likely range from the spread of the monthly history. |
| `investmentGrowthMinor` | The growth of today's investments at `investmentReturn`, compounded monthly. |
| `cashStartMinor`, `cashEndMinor` | The cash at the month's start and end. |
| `cashByDayMinor` | The cash at the end of each projected day of the month, oldest first: the days after today in the current month, so none on its last day. |
| `cashLow` | `{ "day", "amountMinor" }`, the earliest lowest day. |
| `belowWarning` | Whether that day is below `cashWarningMinor`. |
| `plannedEvents` | The number of planned events in the forecast currency in the month, in the current month only those after today. |

Each of the `recurring` entries is `{ "id", "accountId", "kind", "name", "amountMinor", "dayOfMonth", "cash", "choice" }`:

- An entry stands for bookings of the [same payment](#when-the-rule-tags-instead), once a month for at least the last 3 months, with similar amounts and days, seen this month or last month.
- `kind` is `transfer` when any of them is in Transfer, else `income` or `payment`.
- `cash` tells whether the entry is on a cash account.
- `choice` is `confirmed`, `dismissed` or `null`, as you [chose](#put-apiforecastrecurringid) for the entry. An entry with a choice stays in the list even when its bookings no longer meet the first rule, until the current month and the two months before it hold no booking of it.

#### `GET /api/forecast/days`

Lists every day of one month with its cash and entries.

- **Request:** `month` (`YYYY-MM`, default the current month) and `accounts`. The month lies between `firstMonth` of `GET /api/forecast` and 36 months ahead; any other answers `invalidRequest`.
- **Answer:** `{ "status": "ready", "currency", "month", "cash", "startMinor", "days": [{ "day", "booked", "cashMinor", "range", "entries" }], "lowest" }`.
  - `cash` says what makes the cash after today, as in `GET /api/forecast`.
  - `startMinor` is the cash at the end of the day before the month, `null` when unknown.
  - `booked` is `true` up to and including today.
  - `cashMinor` is the cash at the end of the day. Before today it is the booked balance as in `GET /api/cash-balance`, `null` when one of the cash accounts has none for that day. Today it is the accounts' current balance, `cashMinor` of `start`. After today it is the projected cash.
  - `range` is `{ "lowMinor", "highMinor" }`, the model's likely [range](#how-the-cash-of-a-day-is-made) of the cash. It is `null` up to today and on every day whose cash the rules make.
  - `entries` lists, up to today, the booked entries of the cash accounts in the forecast currency on their booking date and the planned events of the day; after today, the [entries](#forecast-entries) expected that day.
  - `lowest` is `{ "day", "amountMinor" }` of the earliest day with the lowest known cash, in the current month only of the days after today, or `null`.
- **Refusals:** `notFound` for an account ID you cannot read.

#### `GET /api/forecast/upcoming`

- **Request:** `limit` (1 to 20, default 5) and `accounts`.
- **Answer:** `{ "status": "ready", "currency", "entries", "nextIncome" }`: the next `limit` [entries](#forecast-entries) from tomorrow on, and the first `income` entry of the next 36 months, or `null`. Planned events never count as income.
- **Refusals:** `notFound` for an account ID you cannot read.

#### Forecast entries

An entry is `{ "day", "kind", "name", "amountMinor", "accountId", "sourceId" }`:

| Entry | `kind` | `name` | `accountId` | `sourceId` |
| --- | --- | --- | --- | --- |
| A monthly entry on a cash account | its own `kind` | its own `name` | its account | the ID of the `recurring` entry |
| A planned event | `planned` | its name | `null` | the ID of the planned event |
| A booked entry | that of the monthly entry it belongs to, or `other` | the counterparty, else the description, else an empty text | its account | the ID of the booking |

- A booked entry has its own amount. Only `GET /api/forecast/days` answers booked entries.
- The kind of a booked entry is the one found at the end of its month, at the end of one of the next two months or today: `transfer` when it is one at any of these times, else the kind found first. It is `other` when the booking belongs to no monthly entry.

#### `GET /api/forecast/model`

Shows whether the model can forecast your cash and how your last run ended.

- **Answer:** `{ "enabled", "running", "failed" }`.
  - `enabled` is `false` while an admin has switched the model off or the server has no Python interpreter for it.
  - `running` is `true` while one of your runs is in progress or waits.
  - `failed` is `true` after a run in which the model did not answer or that could not be saved, until your next run ends.
- **Rules:** the server keeps `running` and `failed` in memory, so a restart clears them.

#### `POST /api/forecast/model/run`

Forecasts your cash with the model again.

- **Request:** no body.
- **Answer:** `202` without a body. Poll `GET /api/forecast/model` until `running` is `false`.
- **Rules:**
  - A request while one of your runs is waiting adds none. A request during your run queues one more behind it.
  - While the model is not enabled, the request starts nothing and still answers `202`.

#### `PUT /api/forecast/recurring/:id`

Confirms or dismisses a monthly payment.

- **Request:** `{ "choice" }`, `confirmed` or `dismissed`. `:id` is the `id` of a `recurring` entry.
- **Answer:** `204`.
- **Rules:** the choice replaces an earlier one and belongs to you alone. Co-owners of the account make their own.

  | Choice | Effect |
  | --- | --- |
  | `confirmed` | The payment stays a monthly one when its amount or day changes more than the rule for `recurring` allows, and with fewer than 3 months in a row. |
  | `dismissed` | The payment is not expected any more, and its bookings do not count as monthly in `GET /api/forecast/days`. The rules spread its amount over the days of a month, like that of any other booking. It stays in `recurring`, so that you can take the choice back. |

- **Refusals:** `notFound` for a payment that is not in your `recurring` list.

#### `DELETE /api/forecast/recurring/:id`

Takes back your choice on a monthly payment.

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound` without a choice on this payment.

#### `GET /api/forecast/events`

- **Answer:** `{ "events": [{ "id", "name", "day", "amountMinor", "currency", "repeat" }] }`, by `day`, then `name`, then `id`. A planned event is an amount you expect once or every year, such as a tax refund or an insurance premium. It belongs to you alone: co-owners and viewers never see it.

#### `POST /api/forecast/events`

- **Request:** `{ "name", "day", "amountMinor", "currency", "repeat" }`.
  - `name` follows the rules of a display name.
  - `day` is a date from 1900-01-01 on.
  - `amountMinor` is a string of minor units in canonical form, not zero and at most 10^12 in absolute value, negative for money that leaves.
  - `currency` is a code of three capital letters.
  - `repeat` is `once` or `yearly`. A yearly event repeats on the same month and day from `day` on, and on 28 February in years without a 29 February.
- **Answer:** `201` with `{ "event" }`.
- **Rules:** you hold at most 200 planned events.
- **Refusals:** `nameInvalid`, `dayInvalid`, `amountInvalid`, `currencyInvalid`, `eventLimitReached`. An unknown field and a `repeat` outside its list answer `invalidRequest`.

#### `PATCH /api/forecast/events/:id`

- **Request:** one or more of the fields of a new event; the others stay.
- **Answer:** `200` with `{ "event" }`.
- **Refusals:** `notFound`, `nameInvalid`, `dayInvalid`, `amountInvalid`, `currencyInvalid`. An unknown field, a `repeat` outside its list and a change of nothing answer `invalidRequest`.

#### `DELETE /api/forecast/events/:id`

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound`.

#### `GET /api/forecast/assumptions`

- **Answer:** `{ "assumptions": { "spendingBasis", "monthlyIncomeMinor", "investmentReturn", "cashWarningMinor" } }`, stored or default.

#### `PUT /api/forecast/assumptions`

Replaces your assumptions.

- **Request:** all four fields. The amounts are in the currency of the forecast.

  | Field | Values | Default |
  | --- | --- | --- |
  | `spendingBasis` | `automatic`, `lastMonth`, `3m` or `12m` | `automatic` |
  | `monthlyIncomeMinor` | A string of minor units from 0 to 10^12, or `null` to take the income of the spending basis | `null` |
  | `investmentReturn` | The nominal yearly return in percent as a decimal string in canonical form, without leading or trailing zeros, `+` or `-0`, from -50 to 50 with at most two decimal places, for example `"5.25"` | `"0"` |
  | `cashWarningMinor` | A string of minor units from 0 to 10^12, or `null` for no warning | `null` |

- **Answer:** `200` with the assumptions exactly as saved.
- **Rules:**
  - `automatic` takes the [model](#cash-forecast) for the cash and the longest available average for everything else.
  - With `lastMonth`, `3m` or `12m`, the rules make the cash too.
  - `monthlyIncomeMinor` counts only while the rules make the cash. While the model makes it, the amount stays saved but changes no figure, because the model already continues your real income.
  - A `3m` saved with release 1.1 became `automatic` in the update, because 1.1 saved its default `3m` with every change of an assumption. Choose `3m` again if you want it.
- **Refusals:** `amountInvalid` for a wrong or missing amount. Any other wrong, missing or unknown field answers `invalidRequest`.

### Savings goals

Goals belong to you alone: co-owners and viewers of an account never see them. Only the goal, its tags and the bookings you took off it are stored; every figure is computed from your bookings and balances at that moment, and one that does not apply is `null`.

| Kind | What counts |
| --- | --- |
| `balance` | The booked balance of one bank or manual account you own. |
| `account` | `startingMinor` plus the tagged bookings on one bank account you own. |
| `elsewhere` | `startingMinor` plus the tagged payments on any bank account you own. Money that leaves an account adds, and money that comes in subtracts. |

#### `GET /api/goals`

- **Answer:** `{ "goals": [{ "id", "name", "kind", "currency", "targetMinor", "targetDay", "startingMinor", "createdDay", "archived", "account", "status", "savedMinor", "remainingMinor", "thisMonthMinor", "neededPerMonthMinor", "paceMinor", "shortfallMinor", "reachMonth", "planMinor", "tags", "automatic" }] }`, active ones first, then by name regardless of case, then by `id`.

| Field | Meaning |
| --- | --- |
| `account` | `{ "id", "displayName", "source" }` with `source` `bank` or `manual`, or `null` for `elsewhere` and once you no longer own the account. |
| `status` | See below. |
| `savedMinor` | What counts now. |
| `remainingMinor` | What is missing to the target, never negative. |
| `thisMonthMinor` | The change since the end of last month, `0` when that balance is not known. |
| `neededPerMonthMinor` | What to save each month, from the end of last month (from today's amount when the balance then is not known), over the current month and every later one that ends by `targetDay`, rounded up. `null` without a target day, after it and once the goal is reached. |
| `paceMinor` | The average change per month over the last three complete months, rounded half away from zero. With tagged bookings it starts with the month of the goal's creation or of its first tagged booking, whichever is earlier; for a balance it takes the months whose start and end balance are known. `null` without such a month. |
| `planMinor` | Where the plan stood at the end of last month, see below. |
| `shortfallMinor` | Only for a goal that is `behind` and has a pace: what is missing on `targetDay` at that pace. |
| `reachMonth` | Only for an `open` goal with a positive pace: the first month (`YYYY-MM`) that ends with the target reached at that pace, or `null` when that is more than 100 years away. |
| `tags` | The number of tagged bookings as `{ "user", "rule", "model" }`, by who tagged them. `null` for `balance`. |
| `automatic` | `active` once you tagged two bookings on the same account and in the same direction, and `notEnoughTags` before. While it is `active` and the goal is not archived, the app [tags more bookings](#automatic-goal-tags) for you. `null` for `balance`. |

The first `status` that applies counts:

| `status` | When |
| --- | --- |
| `unavailable` | The account is gone, or a `balance` goal's account has no balance yet. Every figure is then `null`. |
| `reached` | `savedMinor` is at least `targetMinor`. |
| `overdue` | `targetDay` has passed. |
| `behind` | The goal had saved less than `planMinor` by the end of last month. |
| `onTrack` | The goal has a target day and is not `behind`. |
| `open` | The goal has no target day. |

How `planMinor` is computed:

- It lies on a straight line, by days, from the amount on the day before `createdDay` to the target on `targetDay`, taken at the end of last month and rounded down.
- When that first amount is not known, the line starts on the first later day with a known one.
- When that amount was already above the target, the plan is the target itself.
- It is `null`, and the goal `onTrack`, while the goal has not existed for all of last month or the balance at its end is not known.

#### `POST /api/goals`

- **Request:** the body depends on the kind:

  | Kind | Body |
  | --- | --- |
  | `balance` | `{ "kind": "balance", "accountId", "name", "targetMinor", "targetDay" }` |
  | `account` | `{ "kind": "account", "accountId", "startingMinor", "name", "targetMinor", "targetDay" }` |
  | `elsewhere` | `{ "kind": "elsewhere", "currency", "startingMinor", "name", "targetMinor", "targetDay" }` |

  - `name` follows the rules of a display name.
  - `targetMinor` is a string of minor units from 1 to 10^12.
  - `startingMinor`, what you saved already, is one from 0 to 10^12.
  - `targetDay` is a day from today in Europe/Berlin to 2099-12-31, or `null` for none.
  - `currency` is a code of three capital letters. The other two kinds take the currency of their account.
- **Answer:** `201` with `{ "id" }`.
- **Rules:** you hold at most 50 goals, archived ones included.
- **Refusals:** `notFound` for an account you do not own and for a manual account with `account`; `nameInvalid`, `amountInvalid`, `dayInvalid`, `currencyInvalid`, `goalLimitReached`.

#### `PATCH /api/goals/:id`

- **Request:** one or more of `name`, `targetMinor`, `targetDay`, `startingMinor`, `archived` and `accountId`; the others stay.
- **Answer:** `204`.
- **Rules:**
  - A `targetDay` that has passed is only taken when the goal already has it.
  - `accountId` moves a `balance` goal to another account you own, bank or manual, and gives an `account` goal another bank account once its own is gone.
- **Refusals:** `notFound`, also for an account you do not own and for a manual account with an `account` goal; `nameInvalid`, `amountInvalid`, `dayInvalid`; `currencyInvalid` for an account in another currency. These answer `invalidRequest`: `startingMinor` for a `balance` goal, `accountId` for an `elsewhere` goal, another `accountId` for an `account` goal that still has its account, an unknown field and a change of nothing.

#### `DELETE /api/goals/:id`

Deletes the goal with its tags and keeps the bookings.

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound`.

#### `PUT /api/goals/tags`

Tags bookings to one of your goals.

- **Request:** `{ "bookings": ["<booking ID>", …], "goalId" }` with 1 to 500 booking IDs, each counted even when repeated. `"goalId": null` takes the bookings off their goals.
- **Answer:** `204`.
- **Rules:**
  - The bookings must be on accounts you own. Pending entries cannot be tagged. Tags survive every sync.
  - A booking counts towards one of your goals at most, so tagging it to another goal moves it. Tagging it to the same goal again turns an automatic tag into your own.
  - A booking that leaves a goal this way is remembered as rejected for that goal until you tag it there again.
  - With `null`, a booking without a tag is left as it is.
- **Refusals:** `notFound` when one booking or the goal is not yours; `goalMismatch` when one booking does not fit the goal: an archived goal, a `balance` goal, another currency, or another account than an `account` goal's. Both change nothing.

#### `GET /api/goals/:id/bookings`

Lists the bookings tagged to a goal, newest first by booking date, then by descending booking ID.

- **Request:** `limit` (1 to 50, default 10) and `page` (1 to 10000, default 1).
- **Answer:** `{ "bookings": [{ "id", "account": { "id", "displayName" }, "bookingDate", "valueDate", "amountMinor", "currency", "description", "categoryId", "source" }], "total" }`.
  - `amountMinor` is the booking's own amount, and `categoryId` your own category or `null`.
  - `source` is `user` for a tag you set or confirmed, and `model` or `rule` for an [automatic one](#automatic-goal-tags).
  - `total` counts all of the goal's bookings. A page past the end answers an empty `bookings`, and a `balance` goal has none.
- **Refusals:** `notFound`.

#### `POST /api/goals/:id/match`

Starts a run that tags more bookings to the goal, see [Automatic goal tags](#automatic-goal-tags).

- **Request:** no body.
- **Answer:** `202` without a body. Poll `GET /api/goals/:id/match` until `running` is `false`.
- **Rules:** at most one of these runs of yours waits at a time. It takes along every goal you ask about before it starts.
- **Refusals:** `notFound`; `goalMismatch` for an archived or `balance` goal.

#### `GET /api/goals/:id/match`

Shows the last run that you started for the goal with `POST /api/goals/:id/match`.

- **Answer:** `{ "running", "tagged" }`.
  - `running` is `true` while the run goes on or waits.
  - `tagged` is the number of bookings it tagged to the goal. It is `null` while the run goes on, when it failed, and as long as none has ended since the server started.
- **Refusals:** `notFound`.

### Shares

Only an owner of the item may use the routes under `/:id/shares`; anyone else gets `notFound`. `GET /api/users/lookup` is open to every signed-in user. [Sharing](#sharing) explains the roles and what a share changes.

#### `GET /api/accounts/:id/shares`, `GET /api/depots/:id/shares` and `GET /api/manual-accounts/:id/shares`

List everyone with access to an item you own, you included, ordered by `grantedAt`, then username.

- **Answer:** `{ "shares": [{ "userId", "username", "displayName", "role", "holder", "sharedBy", "grantedAt" }] }`.
  - `holder` is `true` only for the user whose bank login syncs the account.
  - `sharedBy` is `{ "username", "displayName" }` of the user who granted the row, or `null`.
- **Refusals:** `notFound`.

#### `POST /api/accounts/:id/shares`

Shares the account.

- **Request:** `{ "username", "role" }`. The username counts regardless of case. `role` is `viewer` or `owner`.
- **Answer:** `201` with the new share.
- **Refusals:** `notFound`, `userNotFound`, `selfAction`, `alreadyShared`, `ibanTracked`, `shareLimitReached`.

#### `POST /api/depots/:id/shares` and `POST /api/manual-accounts/:id/shares`

Share the depot or manual account.

- **Request:** `{ "username", "role" }`. The username counts regardless of case. `role` is `viewer`; `owner` answers `invalidRequest`.
- **Answer:** `201` with the new share.
- **Refusals:** `notFound`, `userNotFound`, `selfAction`, `alreadyShared`, `shareLimitReached`.

#### `PUT /api/accounts/:id/shares/:userId`

Changes a role.

- **Request:** `{ "role" }`.
- **Answer:** `204`. The role the user already has changes nothing.
- **Refusals:** `notFound`, also for a `:userId` without a row on the item; `userNotFound`, `selfAction`, `holderAccess`, `ibanTracked`.

#### `PUT /api/depots/:id/shares/:userId` and `PUT /api/manual-accounts/:id/shares/:userId`

Change a role. Only `viewer` exists here, so they change nothing; `owner` answers `invalidRequest`.

- **Request:** `{ "role" }`.
- **Answer:** `204`.
- **Refusals:** `notFound`, also for a `:userId` without a row on the item; `selfAction`.

#### `DELETE /api/accounts/:id/shares/:userId`

Revokes a share.

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound`, also for a `:userId` without a row on the item; `selfAction`, `holderAccess`.

#### `DELETE /api/depots/:id/shares/:userId` and `DELETE /api/manual-accounts/:id/shares/:userId`

Revoke a share.

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound`, also for a `:userId` without a row on the item; `selfAction`.

#### `GET /api/users/lookup`

Finds the user you are about to share with.

- **Request:** `username`. A missing or empty one, or one over 64 characters after trimming, answers `invalidRequest`.
- **Answer:** `{ "username", "displayName" }` of the enabled user whose username equals it regardless of case.
- **Refusals:** `userNotFound`.

### Admin only

These routes need an admin session.

#### `GET /api/admin/settings`

Shows the settings in [`config.yaml`](configuration.md).

- **Answer:** `registrationOpen`, `oidc` with `clientSecretSet` instead of the secret, `productId`, `forecastModel` and the `publicUrl` from `.env`.

#### `PUT /api/admin/settings`

- **Request:** `{ "registrationOpen"?, "oidc"?, "productId"?, "forecastModel"? }`.
  - `productId` is the FinTS product ID or `null`.
  - `forecastModel` is `true` or `false`: whether the [model](#cash-forecast) forecasts the cash of all users.
  - `oidc` is `{ "issuer", "clientId", "clientSecret"?, "label" }`, or `null` to switch OIDC off.
  - `clientSecret` is required on the first save, whenever the issuer or the client ID changes, and after a change of the [session passphrase](deployment.md#the-session-passphrase). Otherwise, without it, the saved secret is kept.
- **Answer:** `204`. The change applies without a restart.
- **Refusals:** `publicUrlMissing`, `oidcDiscoveryFailed`, `settingsWriteFailed`. An unknown field or one invalid part answers `invalidRequest`. All of them change nothing.

#### `GET /api/admin/users`

- **Answer:** `{ "users" }`, every user.

#### `POST /api/admin/users/:id/admin`

- **Request:** `{ "admin": true }` or `{ "admin": false }`.
- **Answer:** `204`.
- **Refusals:** `notFound`, `lastAdmin`.

#### `POST /api/admin/users/:id/disable`

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound`, `selfAction`, `lastAdmin`.

#### `POST /api/admin/users/:id/enable`

- **Request:** no body.
- **Answer:** `204`.
- **Refusals:** `notFound`.

#### `POST /api/admin/users/:id/password-reset`

- **Request:** no body.
- **Answer:** `{ "temporaryPassword" }`, shown only this once.
- **Refusals:** `notFound`.

#### `DELETE /api/admin/users/:id`

- **Request:** no body.
- **Answer:** `204`.
- **Rules:** the server disables the user first, which ends their sessions, and then deletes them.
- **Refusals:** `notFound`, `selfAction`, `lastAdmin`; `syncRunning` while a run or another change uses one of the user's bank logins or an account the deletion would remove. The user can then already be disabled. Repeat the deletion, or enable them again.

## Sharing

You can share an account, a depot or a manual account that you own with another enabled user of the app, using the [share routes](#shares). To check whom you are about to share with, `GET /api/users/lookup` shows that user's display name.

### Roles

| | `viewer` | `owner` |
| --- | --- | --- |
| Items | Accounts, depots and manual accounts | Accounts only. It makes the user a co-owner and the account a joint account. |
| May read | The bookings, pending entries, balances and runs of an account, the snapshots of a depot, or the entries of a manual account | The same |
| May change | Nothing: renaming, categorising, sharing and deleting answer `notFound` | Renames, categorises, shares and removes the account like you do |
| Counts in their net worth and spending | Never | Like an account they track themselves |

Categories stay per user: each co-owner sorts the bookings separately.

### Who can change a share

- Every owner of an item can list its shares and grant, change and revoke them. A co-owner can also demote or revoke another co-owner.
- Nobody can share an item with themselves, or change or revoke their own share (`selfAction`).
- Nobody can change or revoke the share of the holder, the user whose bank login syncs the account (`holderAccess`).
- A viewer cannot leave a share; an owner has to revoke it.
- An item holds at most 20 users with access, owners included (`shareLimitReached`).
- A user who already has access answers `alreadyShared`. Change their role with `PUT` instead.
- You cannot make a user a co-owner while they own another account with the same IBAN, for example one their own bank login tracks (`ibanTracked`). You can still give them a viewer share; they then see that IBAN twice, and only their own account counts.
- Making a disabled user a co-owner answers `userNotFound`, as sharing with one does.

When a co-owner is demoted to viewer or revoked, their categories, category suggestions and goal tags on that account's bookings, their choices on its monthly payments and their stored [cash forecast](#where-your-balances-go) are deleted, and their goals on it lose their account. Every change applies from the user's next request on.

### What a recipient sees

- A shared item appears in `GET /api/accounts`, `GET /api/manual-accounts` and `GET /api/overview` with its `role` and `sharedBy`.
- Recipients never see the bank login that syncs a shared account, co-owners included: `loginId` is `null` for them, and the bank login routes answer `notFound`. They can neither see its username or PIN nor start, recover or confirm its runs.
- They do see how the account's runs ended: `lastRun` and `GET /api/accounts/:id/runs` carry each run's result and reason, including reasons that describe the login, such as `loginRejected` and `approvalRequired`.
- A viewer of a manual account sees none of the owner's manual banks: `bankId` is `null`, and `banks` lists only the viewer's own.

### Joint accounts and their bank login

| What happens | What becomes of the joint account |
| --- | --- |
| The holder removes it with `DELETE /api/accounts/:id`, deletes the bank login that syncs it, or is deleted by an admin | It stays with the other co-owners and is detached. |
| A co-owner who is not the holder removes it | They lose their own access, their categories, category suggestions and goal tags on its bookings, their choices on its monthly payments and their stored cash forecast, and their goals on it lose their account. The account stays as it is. |
| Its last owner removes it, deletes its bank login or is deleted | It is deleted with its history; viewers do not keep it. |

- **A detached account** keeps its bookings, balances, checkpoint and its co-owners' categories, goals and goal tags. No bank login syncs it, no run reads it and its `synced` is `false`. An unfinished run of it is closed as interrupted.
- **Its pending entries** no longer count or show, because no sync replaces them any more. Only `GET /api/accounts/:id/pending` still answers those of the last read, until you [track the account again](#sync-a-detached-account-again).
- **Deleting a user** also deletes every detached account that user was the last owner of.
- **Depots and manual accounts** have one owner, so deleting them, their bank login or their owner deletes them for their viewers too.
- **A share whose sharer was deleted** stays, with `sharedBy: null`.

### Sync a detached account again

1. List your own bank login at the same bank with `POST /api/bank-logins/:id/listing`, and poll `GET /api/bank-logins/:id` until `run` is `null`.
2. Track the account's IBAN with `POST /api/bank-logins/:id/accounts`. If you own a detached account with that IBAN and bank code, tracking attaches it to your login instead of adding a new account. If you own several, the oldest one is attached.

What to expect:

- The answer carries that account's `id`. Its name, kind, history and checkpoint stay, and the `displayName` and `kind` of the request change nothing, though both must still be valid. Its old pending entries are deleted, and the next sync brings the current ones.
- It counts toward the 10 accounts of the login. The next sync continues from its checkpoint, as long as that lies at most 88 days before today.
- While a bank login syncs an account you own with that IBAN, for example a joint account that another co-owner syncs, the listing shows the entry as tracked and tracking answers `alreadyTracked`.

### Known limits of sharing

- Any signed-in user can find out whether a username exists, with `GET /api/users/lookup`.
- A detached account is attached again only when you track it; a listing alone does not do that.
- A sync reads at most 88 days back. An account that stays detached for longer [cannot be synced any more](banking-and-sync.md#known-limits).
- Like other changes of a bank login, removing a joint account is kept apart from runs of its login only inside one server process, so run one API server per database.

## Automatic goal tags

Once you have tagged two bookings to a goal on the same account and in the same direction, the app tags more bookings to it. A small model decides which ones. It learns from your own tags, with the same method as [automatic categories](#automatic-categories). Where the model cannot run, [a rule](#when-the-rule-tags-instead) tags instead.

### When bookings are tagged

- **After every sync** that ends `complete` or `partial`, for every owner of the login's accounts, each by their own tags and for all their own goals.
- **On request** with `POST /api/goals/:id/match`, for that goal alone.

An import of a bank export file tags nothing itself; the next sync does.

A sync waits at most 15 seconds for the goal tags and the automatic categories together. Longer runs go on in the background. If the tagging fails, the result of the sync stays the same, and the next sync tags what was left.

### What the model tags

For each of your booked bookings without a goal, the model answers with the likeliest goal, or with none, and how sure it is. The booking gets the tag when all of this holds:

- The model is at least 70 % sure.
- You have tagged two bookings to this goal yourself, on the same account and in the same direction. The other side of a transfer to an account of your own therefore stays untagged.
- The booking has the goal's currency and, for an `account` goal, is on its account.
- It is dated on or after the first booking you tagged to the goal.
- You have not taken it off this goal before.
- Its amount is not zero, and its counterparty, or its description where the bank names none, holds letters.

Every other booking stays as it is, and the app does not suggest a goal for it. Archived goals and `balance` goals take no part. A run asks about at most 5,000 bookings, the newest first.

### What the model learns from

The model learns anew in every run, from bookings on accounts you own:

- **What belongs to a goal:** the bookings you tagged yourself and the automatic tags you confirmed, but not those of archived goals.
- **What belongs to no goal:** bookings without a goal, from the start of the month two years ago on, or from your first tag on if that is older. A booking that you took off a goal always counts here.

These bookings without a goal teach nothing:

- One that reads like a booking you tagged, with the same name and description on whatever account and in whatever direction, because it may only be waiting for its tag. It counts once you have tagged a newer one like it, if its amount is also far from every amount you tagged. Up to twice or half as much is never far, and more than four times or less than a quarter always is.
- One from before the first booking you tagged of the same payee, because the goal did not exist then.

A run learns from at most 500 examples, of which at most 250 come from your tags, the newest first. Bookings that look the same to the model make up one example. So do all bookings on one account of a payee you never tagged, except those you took off a goal.

### When the rule tags instead

The rule takes the place of the model in a run when fewer than 20 payees show what belongs to no goal, and when the model does not answer.

The rule recognises a payment once you tagged two bookings of it to the goal yourself. Bookings are the same payment when they are on the same account, in the same direction and with the same counterparty, or the same description where the bank names none. The comparison ignores case, digits and punctuation and looks at the first 60 characters that remain.

It tags each of your booked bookings of such a payment that:

- is not tagged yet and was not taken off that goal before;
- has the goal's currency and is dated on or after the first booking of the payment that you tagged yourself;
- is within 20 %, or 100 minor units if that is more, of the usual amount, which is the lower median of the amounts you tagged yourself.

A booking that matches two of your goals stays untagged, also when you match only one of them.

### What happens to your bookings

What holds for [automatic categories](#where-your-bookings-go) holds here too: the bookings stay on your server, and the server stores neither the model nor what it learned. Of a run it stores only the tags.

### Known limits of automatic goal tags

- When payments to one payee belong to different goals, or only some of them to a goal, and nothing but the amount tells them apart, some of them get a wrong tag.
- With few payees, for example with only a savings account in the app, the rule does all the tagging. It cannot tell two transfers to the same name with similar amounts apart, so a tag that you remove comes back on the next such booking.

## Automatic categories

The app sorts booked bookings by the categories you chose yourself. It looks at your bookings without a category on the accounts you own or co-own, and sets a category or only suggests one. Each co-owner of an account gets their own categories, by their own choices.

### How a booking is sorted

1. **By a known payee:** if every booking of the payee that you sorted yourself has the same category, the booking gets that category.
2. **By the model:** for the other bookings, a small model answers with the likeliest of your categories and how sure it is.
3. **Not at all:** a booking stays as it is when its amount is zero, or when its counterparty, or its description where the bank names none, holds no letters.

Bookings have the same payee when they go in the same direction and have the same counterparty, or the same description where the bank names none, on whatever account. The comparison ignores case, digits and punctuation and looks at the first 60 characters that remain.

### When a category is set and when it is suggested

| Bookings | Known payee | Model, at the set limit or above | Model, only at the suggest limit or above | Model, below both limits |
| --- | --- | --- | --- | --- |
| New: first stored by the sync that has just ended | Set | Set, but Transfer is only suggested | Suggested | Nothing |
| Older, during the run after a sync | Suggested | Suggested | Suggested | Nothing |
| All, with `POST /api/categories/sorting/run` | Set | Set, but Transfer is only suggested | Suggested | Nothing |

- **After a sync** that ends `complete` or `partial`, the app sorts for every owner of the login's accounts who has not switched sorting off. The sync waits at most 15 seconds for this, and a longer run finishes in the background.
- **Bookings from an imported bank export** count as older.
- **If the sorting fails,** the result of the sync stays the same. Its bookings count as older in the next run.
- **Spending, the forecast and the export** treat an automatic category like one you chose.

### What the model learns

The model learns only from categories you chose or confirmed yourself, never from its own. It learns anew in every run, so a correction counts from the next run on.

- **What it sees of a booking:** the words of the counterparty and the description without digits and punctuation, the direction, and the size of the amount in steps of a factor of two. It sees neither the date nor the account.
- **How it is tested:** each run splits your payees into five groups by name, so the purchases and refunds of a shop are in the same one. It holds back one group after the other from the learning and asks the model about it.
- **The set limit** is the lowest certainty from which on at least 99 % of these answers were right, for at least 20 payees and in at least 2 categories. When there is none, the model sets nothing. There is never one while all your payees but one are in the same category.
- **The suggest limit** is the same with 70 %. When there is none, the model suggests nothing.
- **A payee you sorted into several categories** counts for each of them by its share of the payee's bookings.

| Bound | Value |
| --- | --- |
| Payees you must have sorted before the model runs | 20, in at least 2 categories |
| Examples it learns from | At most 500, one for each category of a payee, from the newest payees |
| Bookings it is asked about in one run | The newest 5,000 that have a payee without a known category |
| Time to answer | 60 seconds. After that the run goes on with known payees alone. |
| Memory of the program | 1.5 GiB. If it needs more, the run goes on with known payees alone. |

The server works on one run at a time, for all users and together with the runs of the [automatic goal tags](#automatic-goal-tags) and the [cash forecast](#cash-forecast).

### What your own choice does

| Your choice | The category | Automatic categories and suggestions for this booking |
| --- | --- | --- |
| You choose a category or accept a suggestion | Becomes yours | A suggestion does not show while the booking has a category, and the next run deletes it. |
| You choose the category that the app has set, which confirms it | Becomes yours | The model learns from it in the next run. |
| You choose another category than the one the app has set | The new one, as yours | The booking gets none again. |
| You remove a category that the app has set | None | The booking gets none again. |
| You remove a category of your own | None | A suggestion that no run has deleted yet shows again. |
| You put an automatic category back with `source` | Automatic again | They are allowed again. |

### Where your bookings go

- Your bookings and the model stay on your server. The model is a Python program that the server starts for a run and that ends with it.
- The server stores neither the model nor what it learned. Of a run it keeps the categories, the suggestions and the figures that `GET /api/categories/sorting` shows.
- The program gets the words of your bookings on its standard input. The server hands it neither the database password nor `SESSION_KEY`, but it runs as the same user as the server.
- The server's log holds no booking text. When the model does not answer or a run cannot be saved, it gets a [fixed line](deployment.md#start-and-stop).

### Known limits of automatic categories

- A sync that ends in any other way than `complete` or `partial` sorts nothing. The bookings it stored before that count as older ones.
- Only a run brings new suggestions. After you sort a payee, its other bookings can show an old suggestion until the next one.
- Nothing undoes a whole run of `POST /api/categories/sorting/run`. You can only change or remove its categories, up to 500 bookings per request.
- If you confirm an automatic category and then remove it, a later run can set it again.

## Cash forecast

The server can forecast your cash with Chronos-3 mini, a ready-trained model by Amazon. The model reads the past daily balances of your cash accounts and continues them for 180 days. It is not trained on your data. Everything else in the [forecast](#forecast) comes from the rules, and so does the cash when the model has no forecast that fits.

### When the model makes the cash

All of these must hold. Otherwise the rules make the cash, and `reason` in `cash` says why.

- The model is enabled: an admin has not switched it off ([`forecast.model`](configuration.md#keys)), and the server has a Python interpreter for it.
- Your `spendingBasis` is `automatic`.
- The stored forecast was made for exactly the cash accounts of the request.
- The balances it was made from end today or earlier, and at most 7 days before the last day through which all these accounts were read. Its 180 days reach past today.

### How the cash of a day is made

The model gives three changes of the balance for each of the 180 days: a low, a middle and a high one. The cash at the end of a day after today is the sum of:

1. the balance of the cash accounts at the end of the last day through which all of them were read;
2. the model's middle change from that day to the forecast day;
3. your planned events after that day, up to the forecast day.

What follows from this:

- **The range** of a day comes from the model too. It is an 80 % range: the model expects one balance in ten below it and one in ten above it.
- **Monthly payments** stay in the lists of entries but add nothing to the cash up to `until`, because the model already continues them.
- **After `until`** the cash goes on from the model's last day with the daily changes of the rules, and has no range.
- **Bookings of today** that the bank already counts are in today's balance, but not in the cash of the days after it, until a sync has read through today.

### When the model runs

- **After a sync** that ends `complete` or `partial`, a run starts for every owner of the login's accounts, once goals are tagged and bookings are sorted. The sync does not wait for it.
- **After a change of `trendAccounts`** in the options of the dashboard, a run starts for you.
- **On request** with `POST /api/forecast/model/run`.
- **An import** of a bank export file starts no run. The next run reads the imported days.

A run reads the accounts in `trendAccounts` when the forecast takes them: you own them, a bank login syncs them, and they have one currency. Otherwise it reads the default cash accounts. It asks nothing and changes nothing when there are none, when they have more than one currency, when they have fewer than 2 complete months or fewer than 60 days of balances, or when the last day through which all were read is 180 days ago or more.

| Bound | Value |
| --- | --- |
| Balances it reads | One for each day, the sum of the accounts, from the first day that all of them cover to the last day through which all were read. At most the newest 1,024 days, because a longer history made the model less accurate. |
| Time to answer | 120 seconds |
| Memory of the program | 2 GiB of address space |

- The server works on one run at a time, for all users and together with the runs of [automatic categories](#automatic-categories).
- When the model does not answer or a run cannot be saved, the run stores nothing. Your last forecast stays in use as long as it fits.

### How accurate it is

**The average miss** in `accuracy` is not a record of old forecasts, because the server keeps none. Each run asks the model again about older versions of today's history:

- The versions end 30, 60 and up to 180 days earlier. Each holds at least 60 days.
- For each one, the run takes the model's balance 30 days later, adds the planned events of these days as you have entered them now, and compares the result with the real balance.
- `averageMissMinor` is the average distance between the two, whether the forecast was too high or too low.

**In a public test** on Czech accounts with 12 months of history, forecasts were made on six days spread over the month, for 400 accounts each:

- **Lowest balance of the next 30 days:** the model missed it by 25 % of a month's spending on average, and the rules with their 12-month average by 34 %. The model was better on each of the six days.
- **Balance after 90 and 180 days:** the model beat the rules, but was about as far off as assuming that the balance stays the same.
- **Not tested:** German accounts and sums of several accounts.

On one account the result can go either way: of 15 single accounts, the model had the smaller miss of the lowest balance on 12. You can therefore [check the forecast on your own data](deployment.md#check-the-cash-forecast-on-your-own-data).

### Where your balances go

- Your balances and the model stay on your server. The model is part of the image, and the server downloads nothing for it.
- The model runs in a Python program that the server starts for a run and that ends with it. The program gets the daily balances on its standard input, without dates, names, IBANs or booking texts.
- The server stores one forecast per user, the newest: the changes for the 180 days, the days its balances begin and end, the time, the model's name, the average miss, and a hash that stands for the accounts.
- When you stop owning one of your accounts, the server deletes your stored forecast, whatever accounts it was for. The rules make the cash until the next run.
- The server's log holds no balance. When the model does not answer or a run cannot be saved, it gets a [fixed line](deployment.md#start-and-stop).

### Known limits of the cash forecast

- The model cannot know what your past balances do not show. Add a planned event for it.
- The model's lowest balance can be too optimistic. In the [public test](#how-accurate-it-is) it was too high on average on each of the six days, by 11 to 27 % of a month's spending.
- Net worth and cash follow different methods, so their curves can differ. Income minus spending does not add up to the change of the cash either.

## Reasons

A failure answers `{ "error": "<reason>" }` with one of these fixed reasons. The two OIDC browser routes send the browser to `/?error=<reason>` instead.

| Reason | Meaning |
| --- | --- |
| `signInRequired` | The request has no valid session. |
| `adminRequired` | The route is for admins only. |
| `passwordChangeRequired` | The user must change the temporary password first. |
| `originRejected` | The `Origin` header does not match the app's address. |
| `invalidRequest` | The body is too large, not JSON or not sent as `application/json`, a field or query parameter is invalid, or the chosen accounts do not fit the request. |
| `notFound` | The route or item does not exist, you have no access to the item, you only view it and the route needs an owner, or the route needs the holder of its bank login. |
| `methodNotAllowed` | The route does not take this method. |
| `setupClosed` | The first admin already exists. |
| `registrationClosed` | Registration is switched off. |
| `usernameInvalid` | The username is not 3 to 64 characters from `a-z`, `0-9`, `.`, `_` and `-`. |
| `passwordInvalid` | The password is not 12 to 256 characters long. |
| `usernameTaken` | Another user has this username. |
| `credentialsRejected` | The username or password is wrong. |
| `accountDisabled` | The user is disabled. |
| `tooManyAttempts` | Too many failed sign-ins or wrong current passwords; wait 15 minutes. Setup, sign-in and registration also answer it while eight such requests are already being handled; send the request again. |
| `currentPasswordRejected` | The current password is wrong. |
| `displayNameInvalid` | The display name is empty or longer than 100 characters, or the name of an account or depot holds control characters. |
| `lastAdmin` | The action would leave no enabled admin. |
| `selfAction` | Admins cannot disable or delete themselves, and nobody can share an item with themselves or change or revoke their own share. |
| `syncRunning` | Something else holds the lock of the bank login or the account in the database, or a run or another change is using a bank login or an account of the user being deleted. |
| `oidcNotConfigured` | OIDC sign-in is not set up. |
| `oidcDiscoveryFailed` | The provider's discovery document could not be read; nothing was saved. |
| `oidcFlowInvalid` | The OIDC sign-in expired, was already used or started in another browser. |
| `oidcRejected` | The provider's answer failed the checks. |
| `publicUrlMissing` | OIDC needs `PUBLIC_URL`. |
| `identityInUse` | This provider identity is linked to another user. |
| `lastSignInMethod` | The user has no password, so the identity cannot be unlinked. |
| `credentialsInvalid` | The bank username or PIN is empty, too long or holds characters the bank does not accept. |
| `labelInvalid` | The bank login name is empty, longer than 100 characters or holds control characters. |
| `loginDuplicate` | You already stored this bank username in another bank login. |
| `loginLimitReached` | You already hold 20 bank logins. |
| `runInProgress` | A run or another change of this bank login is in progress. |
| `bankUnsupported` | The bank is not supported; only `ing` is. |
| `recoveryFailed` | The interrupted run could not be closed, for example because the stored data of the login does not fit together; the run stays interrupted. |
| `notInListing` | The last listing of this bank login has no account with this IBAN or no depot with this number. |
| `entryUnsupported` | The app cannot read this account or depot, or the bank gave no currency for it. |
| `trackLimitReached` | This bank login already tracks 10 accounts or 10 depots. |
| `alreadyTracked` | You already own an account with this IBAN that a bank login syncs, or a depot with this number. |
| `kindRequired` | The bank gave no account kind; send `kind`. |
| `kindInvalid` | For a bank account the kind is not `checking`, `savings` or `creditCard`; for a manual account not `checking`, `savings`, `securities`, `creditCard` or `cash`. |
| `categoryNameInvalid` | The category name is empty, longer than 100 characters or holds control characters. |
| `categoryNameTaken` | You already have a category with this name, regardless of case, or the name is `Transfer` or `Uncategorized`. |
| `colourInvalid` | The hue is not a whole number from 0 to 359. |
| `categoryBuiltIn` | The built-in Transfer category cannot be renamed, given another hue or deleted. |
| `categoryLimitReached` | You already have 100 categories of your own. |
| `nameInvalid` | The manual bank name, the planned event name or the goal name is empty, longer than 100 characters or holds control characters. |
| `currencyInvalid` | The currency is not a code of three capital letters, or the new account of a goal has another currency than the goal. |
| `amountInvalid` | An amount is not a string of minor units in canonical form or exceeds 10^15 in absolute value, a paid-in amount is negative, a paid-in amount was sent for an account that is not `securities`, a planned event amount is zero or exceeds 10^12 in absolute value, a forecast assumption amount or a goal's starting amount is negative or exceeds 10^12, or a goal's target amount is less than 1 or exceeds 10^12. |
| `dayInvalid` | The `day` in a request body, the day of `PUT /api/manual-banks/:id/balances`, is missing, not a date, after today in Europe/Berlin or before 1900-01-01, or the well-formed `:day` of `PUT /api/manual-accounts/:id/entries/:day` lies after today or before 1900-01-01, or the `day` of a planned event is missing, not a date or before 1900-01-01, or the `targetDay` of a goal is missing in `POST /api/goals`, not a date, after 2099-12-31 or, unless the goal already has it, before today. A malformed `:day` in a path answers `notFound`. |
| `manualLimitReached` | You already have 20 manual banks or 50 manual accounts, or the account already holds 2000 entries. |
| `eventLimitReached` | You already have 200 planned events. |
| `goalLimitReached` | You already have 50 savings goals, archived ones included. |
| `goalMismatch` | The goal takes no bookings, because it is archived or counts a balance, or a booking does not fit it: the booking has another currency or is on another account than the goal's. |
| `userNotFound` | No enabled user has this username, or the user you make a co-owner is disabled. |
| `alreadyShared` | The user already has access to this item; change the role instead. |
| `ibanTracked` | The user already owns another account with this IBAN, so they cannot become an owner of this one. |
| `holderAccess` | The share of the user whose bank login syncs the account cannot be changed or revoked. |
| `shareLimitReached` | The item already has 20 users with access, owners included. |
| `settingsWriteFailed` | The server could not save `config.yaml`. Nothing changed. |
| `photoInvalid` | The photo is not valid standard base64, is empty, is not a PNG or JPEG, or its `contentType` does not match the image. |
| `photoTooLarge` | The decoded photo is larger than 2 MiB (2,097,152 bytes). |
| `preferencesInvalid` | The preference change is empty, names an unknown preference, or holds a value outside its list or a switch that is not `true` or `false`. |
| `viewOptionsInvalid` | The view options miss a field, hold an unknown field or a value of the wrong kind or outside its range, the `layout` breaks a layout rule, or the chosen `trendAccounts` have more than one currency. |
| `importFormatUnsupported` | The app reads no export file of this account's bank; only ING account exports are read. |
| `importUnreadable` | The file is not valid standard base64, or it is not an export the app can read: wrong header or metadata, a malformed row, a date or amount it cannot read, rows out of order or outside the period, or running balances that do not add up. |
| `importAccountMismatch` | The IBAN in the file is not the IBAN of this account. |
| `importCurrencyMismatch` | The file holds an amount or balance in another currency than the account's. |
| `importTooLarge` | The decoded file is larger than 2 MiB (2,097,152 bytes). |
| `importGap` | The file ends too early: for an account without a read before the first day the next sync would ask for (88 days before today), for an account with reads before the day before its first covered day. |
| `importBalanceMismatch` | The file's balance at the end of the day before the account's first covered day differs from the balance the stored bookings imply for that day. |
| `importFailed` | The import could not be stored, for example because a run of the login was interrupted or the account's stored state changed; nothing was stored. |
| `internalError` | The server failed unexpectedly. |

## Security headers and access log

### Headers of API responses

The API runs on Hono. Every API response, including the JSON 404 and 405 answers, carries these headers:

| Header | Value |
| --- | --- |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'` |
| `X-Frame-Options` | `DENY` |
| `Strict-Transport-Security` | `max-age=15552000; includeSubDomains`. Browsers ignore it over plain `http://localhost`. |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `Cross-Origin-Resource-Policy`, `Cross-Origin-Opener-Policy` | `same-origin` |
| `Origin-Agent-Cluster` | `?1` |
| `X-DNS-Prefetch-Control` | `off` |
| `X-Download-Options` | `noopen` |
| `X-Permitted-Cross-Domain-Policies` | `none` |
| `X-XSS-Protection` | `0` |
| `Cache-Control` | `no-store` |
| `X-Request-Id` | A fresh UUID. The server never takes over a request ID that the client sends. |

The only exception for the request ID is the last-resort `{ "error": "internalError" }` answer that Bun sends when an error escapes the Hono app; it has none.

### Headers of the web app

The server sends the pages and files of the web app for `GET` and `HEAD` requests outside `/api/`. They carry the security headers above with the same values, apart from these:

- **No `X-Request-Id`.**
- **Pages** have a `Content-Security-Policy` with a fresh nonce per request, and `Cache-Control: no-store`.
- **Files under `/assets/`** carry no `Content-Security-Policy` and are cached for a year, because their names change with their content.
- **Other files** carry no `Content-Security-Policy` either, and `Cache-Control: no-cache`.

### Access log

The server writes one access log line per request to standard output, with the method (an unusual one as `OTHER`), the route pattern, the status, the duration and the request ID:

```text
GET /api/accounts/:id/bookings 200 12ms 0b6e1c2a-5d4f-4e3a-9c8b-7a6f5e4d3c2b
```

- A request that matches no route logs the pattern `-`, and so does every page or file of the web app.
- The log never contains the real path, query values, headers, cookies or bodies.
- The last-resort answer without a request ID writes no line.
- If a log line cannot be written, the response stays the same and standard error gets `Access log write failed: <request ID>`.
- An unexpected error also writes `Request failed: <method> <route pattern> <request ID>` to standard error, so the request ID leads you to the matching access log line.

## OpenAPI and the typed client

`backend/openapi/openapi.json` is the OpenAPI 3.1 description of the API. It is generated from the same zod schemas that the server uses to check requests; the server itself does not serve it. After a route change, [regenerate it](development.md#openapi-file).

- **TypeScript:** use Hono's typed client `hc<AppType>` from `hono/client`, with `AppType` exported by `backend/src/http/api.ts`.
- **Other languages,** such as Kotlin for the planned Android app, can generate a client from the OpenAPI file.

The typed client knows only the failures that a route's handler returns itself. Failures from the shared checks that run before the handler, such as the session, admin, `Origin`, content type, body size and parameter checks, are in the OpenAPI file but not in the client's response types. Treat any `{ "error": "<reason>" }` body as a possible answer.

The typed client sets `Content-Type: application/json` only for calls with a `json` body. For a write without a body, pass the header through the `headers` option:

```ts
import { hc } from 'hono/client';
import type { AppType } from './backend/src/http/api';

const client = hc<AppType>('https://money.example.org');
const id = '<user ID from GET /api/admin/users>';
const jsonType = { headers: { 'Content-Type': 'application/json' } };
await client.api.auth.logout.$post(undefined, jsonType);
await client.api.admin.users[':id'].disable.$post({ param: { id } }, jsonType);
```
