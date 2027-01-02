# Architecture

This guide describes the modules of the backend, the Python part and the web app, the stores and their locks, the container image and CI. The [README](../README.md#architecture) gives the short overview. Read the section for the area you change, and update it in the same change when the description stops being accurate.

- **Bank access:** [bank sync rules](#bank-sync-rules), [FinTS connector](#fints-connector), [bank login runs and the scheduled sync](#bank-login-runs-and-the-scheduled-sync), [bank export imports](#bank-export-imports).
- **Data:** [PostgreSQL storage](#postgresql-storage) with the [lock order](#lock-order), [rule modules without I/O](#rule-modules-without-io), [app settings](#app-settings).
- **Models:** [the shared queue and the Python part](#models-and-the-python-part), [automatic categories](#automatic-categories), [the cash forecast](#cash-forecast).
- **Interfaces:** [API server](#api-server), [web app](#web-app).
- **Delivery:** [verifier and tests](#verifier-and-tests), [container image and Compose](#container-image-and-compose), [CI, publishing and the flake](#ci-publishing-and-the-flake).

A module table names each file without its folder, which the section gives.

## Bank sync rules

`backend/src/banking/` holds the bank-neutral rules. A sync or a listing goes through these modules. `login-sync.ts`, `depot-sync.ts` and `login-listing.ts` use the login operations of the same store, scoped by `login-scope.ts`:

| Module | What it does |
| --- | --- |
| `sync.ts` | Reconciles overlapping reads and commits each batch through the store interfaces in `account-store.ts`. `booking-identity.ts` holds the match key and the ID of a booking, `commit-outcome.ts` runs an operation with a single commit and says how it ended. |
| `login-sync.ts` | Reads the configured accounts of one bank login in turn, each with its own window, until a failure that concerns the whole login. |
| `depot-sync.ts` | Reads the configured securities depots of the login in the same way and saves each complete snapshot through `depot-store.ts`. |
| `login-listing.ts` | Lists the accounts a login returns. |

Rules for API bank logins:

| Module | What it holds |
| --- | --- |
| `bank-credentials.ts` | The form of username and PIN. |
| `display-label.ts` | The name rule for logins, items, planned events, categories, manual banks and accounts, and goals. |
| `account-kind.ts` | The account kinds. |
| `listed-entry.ts` | The listing identity and the bank kinds. |
| `login-limits.ts` | 10 accounts and 10 depots per login, and 20 bank logins per user. |
| `sync-window.ts` | The window per account from the checkpoint, starting at most 88 days back, one day inside the 90-day lookback that `lookback-limit.ts` counts with today. |
| `run-kind.ts` | Listing or sync. |
| `read-kind.ts` | Whether an account run in `sync_runs` is a sync or an import. |
| `storable-text.ts` | The text check that the FinTS reader and the import's ING format share. |
| `account-store-checks.ts`, `depot-store-checks.ts`, `state-values.ts` | The checks of values that enter or leave the stores. |
| `run-summary.ts` | The closed set of run results and their precedence. |
| `web-sign-in.ts` | A bank's online-banking sign-in status, `unknown`, `ok`, `dueSoon` or `overdue`, and its due date from the last confirmation and the bank's rule. |
| `automatic-sync.ts` | A login's automatic-sync switch and daily `HH:MM` time, off at 06:00 by default, and their parsing. |

## FinTS connector

`backend/src/banking/fints/` is the only place that talks to a bank:

| Module | What it does |
| --- | --- |
| `ing-connection` | Shares one ING login across account reads, depot reads and the account listing. |
| `ing-reader` | The single-account entry point. |
| `ing-transport` | Sends a message to ING and bounds the request, the answer and the time. |
| `ing-checked-exchange`, `ing-message-envelope` | One exchange with ING: the dialogue checks and the decoding of the answer. |
| `ing-profile`, `ing-session-token` | The checks of a login's inputs, and the stored form of its FinTS session. |
| `ing-account-labels`, `ing-listed-entries` | Label each listed entry and return its identity for the listing: IBAN or depot number, currency, kind, supported. |
| `ing-reply-bounds` | Refuses a bank answer with more than 1000 segments, 200 `HIUPD` or 16 `HITANS` segments, after the library has decoded it and before its client gets it: `loginReplyUnreadable` in answer to the login message, which halts authentication, otherwise `replyMalformed`. |
| `ing-web-sign-in` | ING's rule that the user signs in to online banking every 90 days, with a warning 7 days before. |
| `ing-diagnostic-events`, `ing-read-result`, `failure-stage`, `library-calls` | The events of the debug trace, the result of a failed read, and the step and origin of a failure. |
| `auth-halt-reasons` | The reasons that halt a login. |
| The other `ing-*` modules | Account and depot matching and statement parsing. |
| `mt535-*`, `depot-statement`, `swift-decimal` | Parse and check securities statements and SWIFT decimals bank-neutrally. |
| `checks`, `types` | Shared validation and results. |
| `fake-ing-bank`, `fake-ing-depot` | The offline fixtures. |

## PostgreSQL storage

`backend/src/storage/` implements the stores in PostgreSQL with Drizzle. `backend/drizzle/` holds the generated SQL migrations, and every start applies them. Generate new ones with `bun run db:generate` and commit them.

### Lock order

Writes that lock rows of several tables take their blocking locks in one order, so that two of them do not deadlock. The category store, the sorting store, the balance forecast store, the choices on monthly payments, the share store, account removal, re-attach, `postgres-user-admin.ts`, `postgres-user-deletion.ts` and `postgres-login-deletion.ts` follow it, with the exceptions below:

1. The per-user tracking lock (`trackingLockQuery`)
2. `users` by id
3. `bank_logins` by id
4. Categories by id
5. Item rows by id
6. Access rows
7. Savings goals by id
8. Bookings
9. Category assignments
10. Goal tags, then goal rejections
11. Category suggestions, then category refusals
12. Choices on monthly payments, then the balance forecast

Rules within that order:

- Category assignment and goal tagging lock the caller's owner rows `for share`. Before that they lock the accounts through a join on those rows, as goal creation and goal changes do, so a request on an account the caller does not own locks nothing of it.
- The store of a sorting run and the switch for automatic categories take the locks of `postgres-sorting-locks.ts`: the `users` row, all the user's categories, every bank account they own, and then their owner rows on these. A run stores only bookings on accounts whose owner row it holds.
- The store of a balance forecast and the store of a choice on a monthly payment take the locks of `postgres-owned-account-locks.ts`: the `users` row, the accounts concerned that the user owns, and then the owner rows on these. Neither stores anything unless it holds the owner row of every account concerned.
- Category assignments, sorting writes, the stores of a balance forecast and of a choice, and all goal writes take the caller's `users` row `for no key update` first, so those of one user run one after another, and a share change or a removal waits for one of them at most.
- A share change or a revoke locks the access row of the user it concerns `for update`, and the removal of an account locks all access rows of that account `for update`.
- `postgres-user-admin.ts` locks the admins and the user it changes. A change of admin rights or of the disabled state takes `for no key update`. It does not wait for writes that hold a user's row `for key share`, such as a category change or a share, and takes its turn with the goal writes, assignments, sorting writes, balance forecasts and new choices of these users.
- A user deletion first disables the user in a transaction of its own, which ends their sessions. It then takes the same rows `for update`, and that lock serializes the deletions. This module is the only caller of `postgres-user-deletion.ts`.
- `postgres-booking-locks.ts` holds the locks an assignment and a goal tag take on the bookings, their accounts and the user's owner rows on them. `postgres-assignment-locks.ts` locks a category's assignments and suggestions with their accounts and bookings.
- `postgres-account-owner-locks.ts` locks accounts and then their access rows once, in id order, for removal and deletion.

Exceptions:

- **The commit of a sync or an import** writes the bookings, the balances and the pending entries before it locks the `bank_logins` row. It holds the login's advisory lock throughout, so tracking, a credential save or a deletion gives up before it locks that row.
- **Credential save and tracking a new item** lock the `bank_logins` row before the holder's `users` row. Both hold the login's advisory lock first. A deletion of the login or the user tries that lock before it locks the `bank_logins` row, so it gives up instead of waiting for that row. The deletion of a user can still wait for the `users` row.
- **The deletion of an account** deletes the balance forecasts of its owners after the bookings and before the access rows. It reaches the savings goals and the choices on monthly payments last, when it clears the goals' account column and the choices go with the account.
- **Taking back a choice** on a monthly payment locks only that row.
- **The end of an ownership** that keeps the account changes all goals of the user on that account in one statement, not by id.
- **The deletion of a login or a user** locks the depot rows after the account access rows and detaches joint accounts one after the other.
- **The deletion of a user** also locks accounts again after the bookings, then deletes the user's manual accounts, and last the `users` row. That cascade removes their categories, goals, sorting state, choices, balance forecast and remaining access rows and clears `granted_by` on the rows they granted.

**Savings goals** (`postgres-goal-locks.ts`) take their locks in this order:

1. The user's `users` row `for no key update`, under which a create also counts against the limit of 50
2. The bank accounts by id that the user owns, and then the user's owner rows on them, or the manual account
3. The goals by id
4. The bookings by id
5. Their tags by booking id

The store of the model's tags (`postgres-goal-tagging-writes.ts`) takes the same locks up to the bookings. It then reads the user's own tags and inserts only tags of bookings that have none.

A deletion of a goal locks the accounts of the goal and of its tagged and rejected bookings before the goal, because an account's deletion clears the goal's account column last.

**The holder's owner row** (`postgres-ownership-rows.ts`) takes the holder's `users` row `for key share`, then the item row `for share`, the order the deletions use.

**Try-locks never wait.** The sync, listings, recovery, the bank export import, credential saves, Done, tracking, re-attach, removal and deletions try the login and account advisory locks of `sync-locks.ts` and give up when they are taken.

**The per-user tracking lock** in the same file does wait. It is keyed on the lowercased user ID and serializes tracking against co-ownership grants and promotions.

### Transaction rules

- **Read-only repeatable-read transactions:** the spending, transaction, booking export, manual account, goal, forecast and import-baseline reads, the inputs of a goal tagging run, of a sorting run and of a run of the balance model, and the sorting state each use one. The net worth reads use one for the accounts and one for the depots.
- **Writes that need read committed** check it through `read-committed.ts`: first-run setup, session creation, the holder's ownership grant, credential save, Done, the bank-login change, category creation and assignment, the sorting writes, the manual writes, share writes, tracking, item removal, user administration, login and user deletion, profile rename, the forecast settings writes, the balance forecast, the choices on monthly payments, the savings goal writes and the settings writes.
- **UUIDs:** the sharing, tracking, removal, manual-entry, user-admin, settings, export, profile-rename, forecast-settings, balance-forecast, payment-choice, sorting and savings goal stores, the category assignment and the import reads lowercase incoming UUIDs before any comparison in JavaScript and any lock key. The bank-login stores require lowercase login IDs instead (`isStoredUuid` in `uuid-text.ts`).
- **PostgreSQL errors** are matched by SQLSTATE and constraint in `postgres-errors.ts`.

### Database connection

| Module | What it does |
| --- | --- |
| `database-settings.ts` | Turns `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` and `DATABASE_PASSWORD` into `DatabaseSettings`. An absolute host is a Unix socket directory; the `CHANGE_ME` placeholder password is refused. |
| `sql-options.ts` | Builds the Bun `SQL` options for every client in `src/` and `scripts/` (no URL, `tls: false`, adapter `postgres`) and names Bun's default pool size of 10 as `poolConnections`, which a test pins. |
| `database-client-environment.ts` | Deletes `DATABASE_URL`, `POSTGRES_URL`, `PGURL`, `PG_URL`, `TLS_DATABASE_URL`, `TLS_POSTGRES_DATABASE_URL` and every `PG*` variable before an entry point connects. |
| `database-wait.ts` | The server's 30-second wait for the database. |
| `database.ts`, `migrate.ts`, `migrated-database.ts` | Open and close the connection, and apply the migrations. |

### Users and sessions

- **Sessions:** the session store creates a session in one read committed transaction that share-locks the user row. It inserts only while the user is enabled and, when the caller passes the password hash it verified, still has that hash.
- **First admin:** `postgres-setup.ts` serializes the first admin with a transaction-level advisory lock in a read committed transaction that it checks.
- **Password time:** every writer of a non-null password hash sets `users.password_changed_at`.
- **OIDC:** `postgres-identities.ts` keeps the linked identities, and `postgres-oidc-flows.ts` the sign-ins in progress.
- **Lookup:** `postgres-user-lookup.ts` finds an enabled user by exact username.
- **Names:** `postgres-users.ts` renames display names in read committed. `item-display-name.ts` holds the display-name fallback shared by every item read and the booking export.

### Bank logins

`bank_logins` holds the auth halt, the FinTS session, the login run journal, the sealed credentials, the approval need, the web sign-in confirmation, the automatic sync setting and the last run. `bank_login_listing` holds its last listing. The checkpoint belongs to each account.

| Module | What it does |
| --- | --- |
| `postgres-bank-credentials.ts` | Seals, stores and opens the username and PIN with the session key, bound to the login ID. A save keeps the stored FinTS session only for the same username and only when `stored-session.ts` opens it, the session check that a run's `LoginRows.load` in `postgres-login-rows.ts` also uses. |
| `postgres-bank-logins.ts` | Creates, lists, changes and deletes logins. A create counts the holder's logins under the `users` row lock of the credential save and refuses the 21st. The label and the automatic sync change in read committed. |
| `postgres-login-state.ts` | The state a login shows. |
| `postgres-login-runs.ts` | Run start and finish, the replaced listing in `bank_login_listing`, and depot results. |
| `postgres-web-sign-in.ts` | Done: records the web sign-in confirmation and lifts the auth halt. |
| `postgres-scheduled-logins.ts` | The ING logins with automatic sync on, held by enabled users, that the scheduled sync may start, each with its sync time. |
| `postgres-login-deletion.ts` | Deletes logins and depots with their history, detaches joint accounts and deletes the rest. |
| `postgres-held-login.ts` | A read's login ID, only for that login's holder. |

### Accounts, runs and checkpoints

`PostgresAccountStore` holds the locking, the checkpoints, the recovery and the booking upsert, which also updates the counterparty name in the nullable `bookings.counterparty` and inserts at most 1,000 rows per statement.

- **Sync runs** are journalled in `sync_runs` outside the account transaction, so a crash leaves a run unfinished and marks the login interrupted.
- **Import runs** go through `withAccount` with the `kind: 'import'` option. It inserts the run inside the transaction and deletes it again when nothing is committed, so an import never marks the login interrupted.
- **Pending entries** live in `pending_bookings`, written by `postgres-pending-rows.ts`. Every complete read replaces them, and an import leaves them untouched.
- **Closing balances** live in `closing_balances`, written by `postgres-closing-rows.ts` in the same transaction. Each complete bank read stores its last statement's closing balance, and each stored import the file's balance on its window end. The store refuses a closing day other than the run's window end, and a run counts as a read of its window exactly when it has that row.
- **`sync_runs.kind`** is `sync` or `import`. An account's `lastRun` in `postgres-account-reads.ts`, each account's last result in `postgres-login-state.ts` and `lastCompleteSync` in `postgres-net-worth-reads.ts` read only sync runs. The runs list, the coverage chain and the day balances take both kinds.
- **Import reads:** `postgres-import-reads.ts` reads what an import decides on. `heldImportTarget` is an account tracked under a bank login the user holds. `importBaseline` is the checkpoint, the first covered day and the balance at the end of the day before it, in one read-only repeatable-read transaction.
- **Depots:** `PostgresDepotStore` appends each complete depot read as a snapshot to `depots`, `depot_statements` and `depot_holdings` (rows in `postgres-depot-rows.ts`), each in its own transaction, apart from the bookings. `postgres-depot-reads.ts` reads the snapshots, and `depot-number.ts` compares depot numbers.

### Tracking, sharing and joint accounts

The access tables `account_access`, `depot_access` and `manual_account_access` record who granted each row (`granted_by`, set null when that user is deleted) and when (`granted_at`). The holder of an account is the user whose login syncs it. When the holder leaves a joint account, the account stays, detached and with its history: `accounts.login_id` is then null, and no run reads the account until a co-owner's tracking re-attaches it.

| Module | What it does |
| --- | --- |
| `postgres-tracked-items.ts` | The listing and tracking from it. It re-attaches a detached owned account through `postgres-account-reattach.ts` and deletes the pending entries from before the detach. |
| `postgres-tracked-item-edits.ts` | Item changes and removal. `postgres-account-removal.ts` removes an account for the caller, and `postgres-account-detach.ts` detaches it and closes its unfinished runs as interrupted. |
| `postgres-access.ts` | The role of a user on an item. |
| `postgres-shares.ts` | Lists, grants, changes and revokes access rows of an account, depot or manual account. `access/share-rules.ts` holds the roles per kind and the 20-row limit, `postgres-share-items.ts` the tables per kind. |
| `postgres-shared-by.ts` | The granter of an access row as `sharedBy` in item reads and share listings. |
| `postgres-ownership-rows.ts` | The holder's owner row on an account or depot that a read or tracking adds, granted in read committed only while the item still belongs to that login. |
| `postgres-owner-data.ts` | Deletes what a user keeps on an account only as its owner: their category assignments, category suggestions and refusals, goal tags and goal rejections on its bookings, their choices on its monthly payments, and the account of their goals on it. It also deletes their balance forecast, whatever accounts that covers. |

The share change, the revoke and `postgres-account-detach.ts` call `postgres-owner-data.ts` for every ownership that ends while the account stays. User deletion uses it for all of a user's booking rows, and the deletion of accounts for the balance forecasts of their owners.

### Categories, spending and transactions

| Module | What it does |
| --- | --- |
| `postgres-categories.ts` | Each user's categories and booking assignments (`categories`, and `booking_categories` with the `source` of each). A choice by hand that changes or removes an automatic category records a refusal in `category_refusals`. An assignment with a source deletes it. |
| `postgres-sorting-reads.ts` | What a sorting run decides on: the categories chosen by hand and the bookings without a category or a refusal, on accounts the user owns. Also the sorting state for the API, and the newest bank read or import. |
| `postgres-sorting-writes.ts` | Stores a run, at most 1,000 rows per statement: it adds automatic categories, replaces the user's `category_suggestions` and records the outcome in `category_sorting`. It fails after 10 seconds of waiting for a lock, because the runs of all users go one after another. Also the switch, which deletes the suggestions when it goes off. |
| `postgres-sorting-locks.ts` | The locks of both writes, see [Lock order](#lock-order). |
| `postgres-spending-reads.ts` | Spending rows per month for the accounts a user owns, from booked entries only, and for a period the net of the Transfer bookings per account, both in one snapshot. |
| `postgres-transaction-reads.ts` | One page of the booked and pending entries of the accounts a user owns, chosen as `postgres-spending-reads.ts` chooses them. One SQL `union all` filters, orders and pages them, with the source of each category, the suggestion, the count per filter and the month's uncategorised count. |
| `pending-entry-day.ts` | Places every pending entry on today for the transaction reads, whatever date the bank gave it. |
| `pending-entry-account.ts` | Leaves the pending entries of an account that no bank login syncs out of the transaction reads and of the net worth reads, because no sync replaces them any more. |
| `postgres-booking-export.ts` | The booked bookings of the accounts a user owns or co-owns, with that user's own category names. |

### Net worth and forecast reads

- **`postgres-net-worth-reads.ts`** loads the figures for net worth per user, accounts (with the sum of their pending entries) and depots each in one transaction. `accountFiguresIn` and `depotFiguresIn` load the same inside a caller's transaction, and `accountHistoryIn` one account's day-balance history over its whole coverage.
- **`postgres-forecast-reads.ts`** is the one read that loads net worth, manual and spending data together, one forecast snapshot per response:
  - the account, depot and manual figures;
  - the booked sums per account, month, currency and category, and the booked bookings with their counterparty. Both cover the accounts the user owns and a login syncs, and are flagged by the user's own Transfer category;
  - the user's planned events and assumptions, their choices on monthly payments and the balance forecast.
- **The bookings of that snapshot** start on the first day of the month 13 months back, counted from today's month or from the asked month when `GET /api/forecast/days` reads an earlier one. `forecast-reads.ts` keeps those older bookings out of the forecast.
- **The sums of that snapshot** start on that day or, when earlier, on the first day of the month 12 months before the earliest synced-through day of those accounts, so an account that stopped syncing keeps its history months.
- **`postgres-balance-forecasts.ts`** keeps the balance model's newest forecast of each user in `balance_forecasts`:
  - a row holds the 180 low, middle and high changes as `bigint[]`, the first and the last day of the balances behind them, the model, the time, the average miss, and the accounts only as a hash;
  - `source` reads what a run needs: the accounts with their day history, the planned events and the accounts of the dashboard's trend;
  - `store` fails after 10 seconds of waiting for a lock, because the runs of all users go one after another.
- **`postgres-recurring-choices.ts`** keeps in `recurring_choices` which monthly payments a user confirmed or dismissed, by the payment's ID, with its account.

### User settings

Each user's settings live in tables that cascade from `users`:

| Table | Content | Module |
| --- | --- | --- |
| `user_preferences` | One row, missing means defaults | `postgres-user-preferences.ts` |
| `user_view_options` | One `jsonb` object per page, written through the `jsonbValue` custom type in `schema.ts` | `postgres-view-options.ts` |
| `user_photos` | The profile photo | `postgres-user-photos.ts` |
| `planned_events`, `forecast_assumptions` | Planned events, and one row of assumptions, missing means defaults. Both are private to the user. | `postgres-forecast-settings.ts` |
| `recurring_choices`, `balance_forecasts` | See [Net worth and forecast reads](#net-worth-and-forecast-reads). Both are private to the user. | `postgres-recurring-choices.ts`, `postgres-balance-forecasts.ts` |

- The first three modules upsert in read committed and answer `userMissing` when the user was deleted mid-request. Deletes are idempotent in read committed.
- An event insert locks the user's `users` row `for no key update` in read committed, then counts the user's events against the limit of 200, then inserts, as category creation and the manual writes do. An event change or delete locks only its own row.
- The assumptions upsert answers `userMissing` when the user was deleted mid-request. `eventsOf` and `assumptionsOf` read both tables inside a caller's transaction.
- `postgres-readable-accounts.ts` maps every account a user can read to its currency.
- `postgres-layout-items.ts` lists the items the dashboard's cards may show a user: the bank accounts they own, the depots they can read and their own categories without Transfer.

### Savings goals

`savings_goals` holds the goals, `goal_bookings` the bookings tagged to them (one goal per booking and user) and `goal_rejections` the bookings the user took off a goal. All three belong to one user and cascade from `users`, the last two also from the goal and the booking. A goal keeps its row with an empty account column when its bank or manual account is deleted.

| Module | What it does |
| --- | --- |
| `postgres-goals.ts` | Creates, changes and deletes goals in read committed. |
| `postgres-goal-locks.ts` | The locks of goals, in the order under [Lock order](#lock-order). |
| `postgres-goal-tags.ts` | Tags bookings by hand, moves them and takes them off a goal, and remembers what leaves a goal as rejected. |
| `postgres-goal-rule.ts` | Runs the goal rule for one user in one transaction, and names the owners of the accounts on a bank login. Its run fails after 10 seconds of waiting for a lock, as the store below does. |
| `postgres-goal-tagging-reads.ts` | What a run of the goal model decides on: the goals that it may tag for, the hand-made tags of all goals that take bookings, and the bookings without a goal on accounts the user owns. It reads no untagged booking when the model may tag for no goal. |
| `postgres-goal-tagging-writes.ts` | Stores the model's tags as far as the model may still set them. It fails after 10 seconds of waiting for a lock, because the runs of all users go one after another. |
| `postgres-automatic-goal-tags.ts` | What the rule and the model share: the rejections among their matches, and the insert of their tags, 1,000 per statement. |
| `postgres-goal-reads.ts` | Loads a user's goals, their tagged bookings on accounts the user still owns and the account and manual figures, or one page of the bookings of a goal, each in one read-only repeatable-read transaction. |

- **A tag write** locks, beside the goal that takes the bookings, every goal they leave, because a rejection refers to that goal.
- **A rule run** locks the accounts of the user's tagged bookings with the owner rows and all of the user's goals. It then reads the hand-made tags. Only when a goal knows a payment does it also read the untagged bookings on the accounts of the known payments, from their first hand-made tag on, and then the rejections of the goals and bookings that match.

### Manual accounts

`manual_banks`, `manual_accounts`, `manual_account_access` and `manual_entries` hold each user's manual banks, manual accounts with their access rows and dated balance entries.

| Module | What it does |
| --- | --- |
| `postgres-manual-banks.ts`, `postgres-manual-accounts.ts`, `postgres-manual-entries.ts` | Keep the banks, accounts and entries. |
| `postgres-manual-owner.ts` | The ownership and read predicates, the caller's own bank ID, and the lock every manual write takes first: read committed, the user's `users` row `for no key update`. |
| `postgres-manual-reads.ts` | A user's manual banks and every manual account they can read, shared ones without the owner's bank, with their entries in one read-only repeatable-read transaction (`manualFiguresIn` inside a caller's transaction). |
| `postgres-user-deletion.ts` | Deletes the user's own manual accounts only after the bank-login and detached-account sync checks. |

## Rule modules without I/O

These folders under `backend/src/` hold rules that neither read nor write anything, so they can be tested alone.

### Net worth (`net-worth/`)

| Module | What it holds |
| --- | --- |
| `account-day-balance.ts` | The coverage from the windows of the runs with a closing balance, syncs and imports alike, and the end-of-day balance from the newest closing balance. `postgres-import-reads.ts` uses its `balanceAt` for an import's balance check. |
| `depot-figures.ts` | The statement value, the paid-in amount rounded once, and the statement at a day from that day or the 6 days before. |
| `manual-balance.ts` | The manual entry current at a day, and the newest one. |
| `net-worth-total.ts` | The buckets for bank and manual account kinds, the counted items, the totals with split and after pending, and the change since the month end. |
| `cash-series.ts` | The daily cash balance. |
| `decimal-product.ts` | Exact decimal products and sums, and the monthly compounded value of the forecast's investment return. |
| `figures.ts` | Their types. |

### Manual accounts and categories

| Module | What it holds |
| --- | --- |
| `manual-accounts/manual-account-kind.ts` | The five kinds. |
| `manual-accounts/manual-input.ts` | Names, currency, bounded amounts and paid-in, and entry days from 1900-01-01 to today. |
| `manual-accounts/manual-limits.ts` | The limits of manual banks, accounts and entries. |
| `manual-accounts/reported-paid-in.ts` | Paid-in is reported only for securities. |
| `categories/category-rules.ts` | Names, the form of a colour, the built-in Transfer category and the limits. |
| `categories/spending.ts` | The net for a category, outgoing only for Uncategorized, Transfer left out, and the uncategorised inflow. |
| `categories/sorting-kinds.ts` | Who set a category, what the model could do in a run, and the number of payees it needs. |
| `categories/sorted-payees.ts` | What the categories chosen by hand say about payees: the known ones, and the model's examples. Also what the model sees of a booking. |
| `categories/sorting-decisions.ts` | What a run sets and what it suggests, from the known payees and the model's answers. |

### Forecast (`forecast/`)

| Module | What it holds |
| --- | --- |
| `history-months.ts` | The complete months, the history months and the first day of the monthly sums. |
| `monthly-flows.ts` | Income and spending per month over the accounts that cover it, and the cash accounts' net flow. |
| `spending-bases.ts` | The averages of the three spending bases, and which of them a stored choice takes, `automatic` included. |
| `recurring-payments.ts` | Detecting monthly entries with the bookings of their runs, what the user's choices keep in the list or take out of the expected entries, how far back a detection reads, and scheduling the entries. |
| `recurring-choices.ts` | The two choices on a monthly payment. |
| `booked-entries.ts` | A month's booked entries up to today with their kinds, and its planned events of those days. |
| `month-days.ts` | A month's days from the booked balances, today's cash and the projection, with the cash before the month and the lowest day. |
| `day-entry-order.ts` | The order of one day's entries. |
| `append-to-group.ts` | Grouping in time proportional to the entries, for the three modules that group bookings or days. |
| `lowest-cash.ts` | The earliest day with the lowest known cash. |
| `planned-events.ts` | The days of planned events. |
| `day-spread.ts` | A monthly amount spread over the days. |
| `forecast-range.ts` | The likely range, with `isqrt`. |
| `forecast-projection.ts` | The forecast: daily cash and net worth, the months and the summary. |
| `last-read-day.ts` | The last day through which all of some accounts were read. |
| `balance-series.ts` | The summed daily balances that the balance model reads, 60 to 1,024 days, and their older versions for the average miss. |
| `balance-path.ts` | The model's forecast as it is stored, its bounds, and the hash that stands for its accounts. |
| `average-miss.ts` | The average miss from the forecasts of the older versions. |
| `cash-forecast.ts` | Whether the model or the rules make the cash, and why. |
| `modelled-cash.ts` | The daily cash and its range from a stored forecast, and how the rules go on after its last day. |
| `forecast-types.ts` | Their types, and `forecastMonths`, the 1–36 month range shared by the forecast route and the forecast view page. |
| `forecast-settings-input.ts` | The strict input schemas of planned events and forecast assumptions, the reason of the first failing field, the limit of 200 events and the default assumptions. |

### Savings goals (`goals/`)

| Module | What it holds |
| --- | --- |
| `goal-kinds.ts` | Kinds, tag sources, statuses and the limits. |
| `goal-input.ts` | The strict input schemas, the reason of the first failing field and which target days are allowed. |
| `goal-change.ts` | Why a stored goal refuses a change. |
| `goal-fit.ts` | Whether a booking can count towards a goal. |
| `saved-amounts.ts` | What counts towards a goal, now and at the end of each day, from tagged bookings, a bank balance or a manual one. |
| `goal-progress.ts` | The status and figures of a goal on a day, and the first day they need a balance for. |
| `payment-group.ts` | The payments of which the user's own tags hold two or more. |
| `goal-rule.ts` | Which untagged booking goes to which goal, by the known groups and the forecast's typical amount. |
| `tagging-places.ts` | The accounts and directions in which the user has tagged two bookings to a goal, and which bookings the model may tag there. |
| `tagged-payments.ts` | Which bookings without a goal show the model what belongs to none. |
| `goal-examples.ts` | What the model learns from: at most 500 examples in a fixed order. |
| `model-tags.ts` | The tags that the model's answers give, from a confidence of 0.7 on. |

`payments/payment-key.ts` says which bookings are payments of one kind: account, direction and normalised counterparty, else description. The forecast uses it, with its hash as entry ids, and so do the savings goals. Without the account it is the payee, by which automatic categories sort. `payments/booking-question.ts` says what a model sees of a booking.

### Preferences and card layouts (`preferences/`)

| Module | What it holds |
| --- | --- |
| `preference-values.ts` | The allowed values and defaults. |
| `preference-change.ts` | One change of the preferences. |
| `view-pages.ts` | The pages with view options. |
| `view-options.ts` | The strict per-page schemas and the field-by-field read merge. |
| `card-layout.ts` | The card layouts, see below. |
| `trend-accounts.ts` | Readable accounts first, then one currency. |

`card-layout.ts` owns these parts of a layout; per-type widths, heights and size steps belong to the frontend:

- each page's card types and the default layouts, which the view-options read serves as `defaultLayout`;
- the generic bounds: 10 columns, at most 24 cards, row slots and widths inside the grid, no two cards sharing a column in one row slot, size steps 0 to 2, and an optional height of 1 to 300 rows. Each type shows once, except the types bound to an item, `account`, `depot` and `category`, with up to 10 cards each on different items;
- the forgiving layout read, which drops cards of types the page no longer has and cards on items the user can no longer show, and reads an invalid layout as `null`;
- `boundItems`, the items `preference-routes.ts` checks on a write;
- the mapping of 1.0 `sections`, read as the default dashboard layout without the cards 1.0 had switched off.

### Other rules

| Module | What it holds |
| --- | --- |
| `dates/calendar-date.ts`, `dates/calendar-month.ts` | Calendar days and months. |
| `decimals/scaled-decimal.ts` | The exact decimal parsing shared by the MT535 parser, the paid-in figure and the forecast's return rate. |
| `profile/` | The photo format and base64 checks. |
| `exports/bookings-csv.ts` | The CSV format of the booking export. |
| `auth/display-name.ts` | The display-name rule shared by setup, registration and the profile. OIDC uses only its maximum length. |

## App settings

`backend/src/config/` holds the app settings (FinTS product ID, registration, the switch of the balance model, OIDC) in `config.yaml`, by default `/config/config.yaml`; `CONFIG_FILE` overrides the path.

| Module | What it does |
| --- | --- |
| `app-config.ts` | Types, defaults and the path. |
| `config-document.ts` | Strict parse and canonical serialize, version 1. Only the `forecast` section may be missing, because release 1.1 wrote none. |
| `config-file.ts` | Bounded UTF-8 read, and atomic temp-file write and rename. |
| `config-loader.ts` | Loads the file, or writes the default file on the server's first start. |
| `config-messages.ts` | Fixed start messages that never echo file text. |
| `config-store.ts` | The in-memory value, serialized updates and subscribers. |
| `config-settings-store.ts` | The `SettingsStore` for registration and OIDC. |
| `settings-change.ts` | One admin change applied to the config. |

- The first start writes the default file and `PUT /api/admin/settings` writes changes, both atomically through this module. Nothing else writes the file.
- Changes apply without restart, and hand edits apply at the next start.
- This holds only with one API server process per config volume.

## Bank login runs and the scheduled sync

`backend/src/sync-jobs/` runs listing and sync jobs for API bank logins inside the server. It also holds the runs of [automatic categories](#automatic-categories) and of the [cash forecast](#cash-forecast).

### Runs

| Module | What it does |
| --- | --- |
| `login-runner.ts` | Keeps at most one run per login and at most `maxConcurrentRuns` jobs at work in this process. |
| `run-capacity.ts` | That limit: two, from the pool size of 10, three connections per run and four kept for requests. |
| `login-job.ts` | Runs one job, see below. |
| `login-stores.ts` | Loads the stores of one login for a run, recovery and the bank export import. |
| `login-recovery.ts` | Closes an interrupted run. |
| `after-sync.ts` | The `afterSync` of the app context: queues the runs of the goal tags, then those of the sorting, waits for both together, and last queues the runs of the cash forecast, for which it does not wait. None stops when another fails. |
| `run-trace-recorder.ts`, `run-trace.ts` | The debug trace of a run, see below. |

**Waiting and stopping:** the runner lets further runs wait in start order while they count as running. On shutdown it waits for running runs, drops the waiting ones and starts none afterwards. It also lets the scheduled sync wait for one run.

**One job** (`login-job.ts`):

1. Before a sync it asks for the newest stored bank read or import of any account; the sync goes on when that fails. It records the start, opens the stored credentials, reads the FinTS product ID from the config store and loads the login's stores. When one of them is missing, the run ends without contacting the bank.
2. It runs the ING connection.
3. After a sync that ends `complete` or `partial`, once the store has released the run's locks and connections, it calls the optional `afterSync` with the newest read from step 1, and swallows every failure in it.
4. It records the run as finished.
5. When the app context has a debug sink, it hands the sink one block from `run-trace.ts` with the FinTS events that `run-trace-recorder.ts` collected: a header with the run's result, then the trace lines filtered by the run's reasons, each line prefixed `debug: `.

**Exclusive writes:** every write that changes what a run uses runs inside `LoginRunner.exclusive`: credentials, Done, login deletion, removal or detach of an attached account, depot deletion, recovery, tracking and re-attach, user deletion and the bank export import. This holds only with one API server process.

### Scheduled sync

`scheduled-sync.ts` ticks on every minute boundary, one tick after the other. `sync-time.ts` parses and formats a login's `HH:MM` sync time (its `clockTimePattern` is shared with the bank-login response schema) and finds the first run time strictly after a given instant in Europe/Berlin.

- **A tick** reads the eligible logins and queues, once, every login whose own time fell after the last successful tick (at start, the start instant) and at most 24 hours back. It keeps the time each queued login fell due at, and updates it when a queued login falls due again at a new time.
- **One worker** starts the queued logins one after the other through the runner and waits for each job or for stop. Before each start it re-reads the eligible logins in the same serial chain.
- **It drops** a login no longer listed, or whose new time after its queued due instant had not arrived by the last tick.
- **It skips** a login whose web sign-in is overdue, or that the runner reports busy. `web-sign-in-rules.ts` picks the web sign-in rule by bank code.
- **It logs** one counts-only line when it ends after handling at least one login.
- **A failed read** writes `Scheduled sync failed.` once per run of failures, after the counts when the worker's re-read fails. It keeps the queue and is retried at the next tick.
- **After `stop()`** neither the timer nor `tick()` does anything.

### Server entry

`backend/scripts/serve.ts` always builds and starts the scheduler, without reading the config, and stops it before the server. After the server it stops the queue of the model runs, for which it waits at most 5 seconds, and then the login runner. With `--debug`, its only argument, it gives `createAppContext` a sink that writes each block to stdout in one write. Creating an app context never starts the scheduler.

## Bank export imports

`backend/src/imports/` imports a bank's export file into an account tracked under a bank login.

| Module | What it does |
| --- | --- |
| `import-file.ts` | The parsed file (IBAN, period, closing balance and the rows oldest first, each with its running balance) and the format profile type. |
| `import-formats.ts` | Picks the profile by bank code. |
| `ing-csv.ts` | ING's profile: decodes Windows-1252, reads the metadata lines and the fixed header, turns amounts straight into minor units and checks the period, the order and the running balances. |
| `import-upload.ts` | Decodes the standard base64 upload and refuses more than 2,097,152 bytes. |
| `import-bounds.ts` | The days and amounts PostgreSQL can store for an imported booking. |
| `import-plan.ts` | Decides what a parsed file adds, without I/O. |
| `import-delivery.ts` | Builds the commit from that plan, without I/O. |
| `history-import.ts` | Runs one import. |

**The plan** is one of these:

- a first read up to the file's last closed day, for an account without a checkpoint. The file must end on or after the first day a sync asks for;
- the days before the account's first covered day, for an account with a checkpoint, when the file's balance at the end of the day before matches the stored one;
- nothing.

**The commit** uses the booking identity of `banking/booking-identity.ts` with same-key ordinals in file order. For a first read it adds a checkpoint and a booked balance dated 00:00 Europe/Berlin of the next day, through `nextRunAt` of `sync-jobs/sync-time.ts`.

**One import** (`history-import.ts`):

1. It reads the target with `heldImportTarget`.
2. Inside `LoginRunner.exclusive` for the target's login, it reads the target again (`notFound` if its login changed) and the baseline with `importBaseline`.
3. It parses and plans the file.
4. It commits through `withAccount` of the login's `PostgresAccountStore` from `loadLoginStores` with the `kind: 'import'` option, after checking inside the transaction that the checkpoint is still the one it read.

A run that holds the login answers `runInProgress`, a store `busy` answers `syncRunning`, and every other store failure answers `importFailed`.

## Models and the Python part

Three programs of the Python package in `ml/` work on a user's data, in runs of one user each: one [tags bookings to savings goals](#automatic-goal-tags), one [sorts bookings](#automatic-categories) and one [forecasts the cash](#cash-forecast). The first two share a learner. The server starts a program when a run needs it.

### The shared queue and the Python call

| Module under `backend/src/` | What it does |
| --- | --- |
| `ml/run-queue.ts` | Runs work one after the other for the whole process, because each piece may start Python. The app context gives all three kinds of runs the same queue. On stop it drops the waiting work and ends the piece in progress. |
| `ml/goal-model.ts`, `ml/category-model.ts`, `ml/balance-model.ts` | One per program: writes the request and checks the answer against a strict schema. An answer that fails the check counts as none. |
| `ml/booking-labels.ts` | The request that the first two share, and which answer belongs to which booking. |
| `ml/python-model.ts` | The options that all three take, and the reading of their JSON. |
| `ml/python-call.ts` | Runs one Python module as a child process, see below. |
| `ml/bounded-wait.ts` | Waits for work, but at most for a given time. |
| `sync-jobs/user-runs.ts` | Remembers in memory which users have a run and whose last one failed, for the sorting and the forecast each on its own. |

**The Python call** runs `$ML_PYTHON -I -B -m` with the module `fylgja_ml.goals`, `fylgja_ml.categories` or `fylgja_ml.balances`:

- The request goes to standard input and the answer comes from standard output, both as JSON. The arguments hold no booking text and no balance.
- The environment holds only `PATH`, `OMP_NUM_THREADS` and `OPENBLAS_NUM_THREADS`. Without that list, Bun would pass on the server's own environment with its secrets.
- Standard error is discarded.
- The server kills the program after 60 seconds for goals and categories or 120 seconds for balances, after 8 MiB of output, or when it stops itself. The same time limit and stop end the wait for output that a process of an ended program keeps open.
- The program limits its own address space, to 1.5 GiB for goals and categories and 2 GiB for balances, or keeps a lower limit from outside. When it needs more, it ends with an error and without an answer.
- When the model does not answer, the server writes one fixed line to its own standard error, unless it is stopping or `ML_PYTHON` is unset.

| Module under `ml/src/fylgja_ml/` | What it does |
| --- | --- |
| `requests.py` | What all programs share: the check of a field's type and the memory limit. |
| `learning_request.py` | The request that `goals.py` and `categories.py` share: the bookings with a label and those to answer for. |
| `goals.py` | The program for savings goals: writes the likeliest goal, or none, for each booking. |
| `categories.py` | The program for categories: writes the likeliest category for each booking, and the limits. |
| `category_learner.py` | What counts of a booking (words, parts of words, direction, size of the amount), and the model: TF-IDF weights and a logistic regression from scikit-learn. |
| `confidence_limits.py` | The set limit and the suggest limit, from the answers for payees held back in five groups by name. |
| `balances.py` | The program for balances: checks the request, 1 to 200 series of 60 to 1,024 days, and writes the answer. |
| `balance_paths.py` | Asks Chronos-3 mini for a low, a middle and a high change on each of the next 180 days, for every series on its own. |

**The model file** of Chronos-3 mini comes from `ml/fetch-model.sh`, which pins the revision and the checksums for the image, CI and development. It lies in the Python environment under `share/chronos-3-mini`, and nothing is downloaded at runtime.

### Automatic goal tags

The [API guide](api.md#automatic-goal-tags) gives the rules.

| Module under `backend/src/` | What it does |
| --- | --- |
| `sync-jobs/goal-tagger.ts` | Queues the runs, after a sync for all goals of each owner, or for the goals a user asks about. A sync waits at most 15 seconds for its runs. It remembers in memory how the last requested run on a goal ended, until the goal is deleted. |
| `sync-jobs/goal-tagging-outcome.ts` | Decides one run: the questions, the examples, and the tags or that the rule has to run. |

**One run:**

1. It reads its input in one transaction. It ends here when the model may tag for no goal, or no booking is left to ask about.
2. It asks the model, unless too few payees show what belongs to no goal. It holds no database connection meanwhile.
3. It stores the tags in one transaction, unless the server is stopping. A requested run stores only those of the goals it was asked about. The store checks again what the user may have changed meanwhile: whether the booking and the goal still exist, whether the goal still has enough tags of the user's own and takes the booking, and whether the user has tagged the booking or taken it off the goal.
4. When the model was not asked or did not answer, the rule runs instead, in the same turn of the queue: once for all goals after a sync, and once for each goal that a requested run was asked about, each time in a transaction of its own. It does not run when the server is stopping.

One user has at most one requested run waiting. It takes along the goals the user asks about before it starts.

### Automatic categories

The [API guide](api.md#automatic-categories) gives the rules.

| Module under `backend/src/` | What it does |
| --- | --- |
| `sync-jobs/category-sorter.ts` | Queues the runs, after a sync or for older bookings. A sync waits at most 15 seconds for its runs. |
| `sync-jobs/sorting-outcome.ts` | Decides one run: the questions for the model, and what to set and suggest. `scripts/check-categories.ts` uses it too. |

**One run:**

1. It reads its input in one transaction. After a sync it ends here when the user has switched sorting off.
2. It sorts by known payees. It asks the model about the rest only when the user has sorted enough payees and a booking is left to ask about. It holds no database connection meanwhile.
3. It stores the result in one transaction, unless the server is stopping. It skips a booking or a category that has gone since the read, and a booking that the user has sorted or refused meanwhile.

### Cash forecast

The [API guide](api.md#cash-forecast) gives the rules. A run only stores the model's forecast. Every read of the forecast decides anew whether that fits (`forecast/cash-forecast.ts`).

| Module under `backend/src/` | What it does |
| --- | --- |
| `sync-jobs/balance-forecaster.ts` | Queues the runs, after a sync, on request and when the accounts of the dashboard's trend change, but none while another run of the user waits to start or the model is not enabled. Nothing waits for its runs. |
| `sync-jobs/balance-forecast-outcome.ts` | Decides one run: the accounts, the series, the question to the model and the average miss. `scripts/check-forecast.ts` takes the accounts from it too. |

**One run:**

1. It ends here when an admin has switched the model off since the run was queued.
2. It reads its input in one transaction, with the day history of the last 1,204 days: a whole series of 1,024 days, up to the oldest last read day whose forecast still reaches past today.
3. It asks the model once, about the series and up to six older versions of it. It holds no database connection meanwhile. With too little history it asks nothing and leaves the stored forecast as it is.
4. It replaces the user's stored forecast in one transaction, unless the server is stopping. It stores nothing when the user, or their ownership of one of the accounts, has gone since the read. That does not count as a failure.

## API server

`backend/src/http/` runs the API server that `backend/scripts/serve.ts` starts on Hono. Every route outside the public list pinned in `backend/tests/fixtures/api-routes.ts` and checked by `backend/tests/api/route-table.test.ts` needs a session, and an item the user cannot see answers the same 404 as a missing one.

### Server and middleware

| Module | What it does |
| --- | --- |
| `server-settings.ts` | Reads the server's settings from the environment. |
| `server-messages.ts` | The fixed start messages that the server and the verifier print. |
| `server-app.ts` | The global middleware (request ID, no-store, secure headers, the access log, client address) and the 404/405/500 answers. |
| `app-context.ts` | Builds the stores, the read-only `SettingsStore` over the config store, the process-local `LoginRunner`, `GoalTagger`, `CategorySorter` and `BalanceForecaster`, the queue that the last three share, the three models, whether the balance model is enabled, and the bank transport, which tests replace with the simulated bank. |
| `api.ts` | Mounts one chained sub-app per area (`*-routes.ts`, with zod schemas in `*-schemas.ts`) and exports `AppType` for `hc`. |
| `frontend-pages.ts` | Loads the built frontend's `server/server.js` from `FRONTEND_DIR` and, after the API routes, hands only non-API `GET` and `HEAD` requests to it. |
| `trusted-proxy.ts` | Takes the client address from `X-Forwarded-For` only on connections from a trusted proxy, and reads entries with brackets or a port. |
| `rate-limit-address.ts` | The throttle key for that address, an IPv6 address by its /64 network. |

- When `FRONTEND_DIR` is set and the module cannot be loaded, `scripts/serve.ts` stops with `frontendUnavailable`, exit 2, before it reads `config.yaml`.
- The pages keep the frontend's own headers. Every `/api` answer, the JSON 404/405 and the 500 of a failing page handler keep the no-store and security headers.
- The access log never holds paths, queries, headers, cookies or bodies.
- `bun run openapi:generate` writes the committed `backend/openapi/openapi.json`; a test fails when it is stale.

### Guards

The guards of a route run after the route matched, in this order:

1. Origin
2. JSON content type
3. Body limit. The photo upload and the import raise it to 3 MiB through the optional limit of `writeGuards`, `limitedJsonObject` and `readJsonBody`.
4. Session, with forced password change
5. Admin, bank-login holder or item role (`item-role-guards.ts`)

Setup, sign-in and registration pass `hashing-guard.ts` after their body checks: at most eight such requests run at a time (`auth/hashing-slots.ts`), and a further one answers `tooManyAttempts`.

### Routes

| Module | Serves |
| --- | --- |
| `health-routes.ts`, `setup-routes.ts` | `GET /api/health` and `/api/setup`. |
| `auth-routes.ts`, `oidc-routes.ts` | `/api/auth` and `/api/auth/oidc`. `GET /api/auth/me` also answers `hasPhoto` and the preferences. |
| `admin-user-routes.ts` | `/api/admin/users`. |
| `account-read-routes.ts`, `depot-read-routes.ts` | The reads on `/api/accounts` and `/api/depots`. |
| `admin-settings-routes.ts` | `/api/admin/settings`. Checks every part of a settings change, including OIDC discovery, and then writes it with one `ConfigStore.update`. |
| `bank-login-routes.ts` | `/api/bank-logins`, holder only, including Done (`POST /api/bank-logins/:id/web-sign-in`). |
| `tracked-item-routes.ts` | The item changes on `/api/accounts/:id` and `/api/depots/:id`, any owner. Removing an account removes it for the caller. |
| `account-import-routes.ts` | `POST /api/accounts/:id/import`, only for the holder of the bank login that syncs the account. It decodes the base64 upload before it looks up the account. Schemas in `account-import-schemas.ts`. |
| `share-routes.ts` | `/api/accounts/:id/shares`, `/api/depots/:id/shares` and `/api/manual-accounts/:id/shares`, owner only, with `share-schemas.ts` and `share-json.ts`. |
| `user-lookup-routes.ts` | `GET /api/users/lookup`, with `user-lookup-schemas.ts` and `username-input.ts`. |
| `net-worth-routes.ts` | `GET /api/overview`, `GET /api/net-worth/history` and `GET /api/cash-balance`. |
| `category-routes.ts` | `/api/categories`, including `PUT /api/categories/assignments`, for the user's own data. |
| `category-sorting-routes.ts` | `/api/categories/sorting` and its `/run`, for the user's own data, with `category-sorting-schemas.ts`. `api.ts` mounts it before `category-routes.ts`, whose `/:id` would match `sorting`. |
| `spending-routes.ts` | `GET /api/spending` and `GET /api/spending/monthly`, for the user's own data. `read-api/spending-reads.ts` and `spending-json.ts` build the responses. |
| `transaction-routes.ts` | `GET /api/transactions` for the user's own accounts, with `transaction-schemas.ts`. `period-query.ts` holds the 366-day period rule it shares with `GET /api/spending`. |
| `profile-routes.ts` | `PATCH /api/profile` and `/api/profile/photo`, with `profile-schemas.ts`. The upload is JSON base64. |
| `preference-routes.ts` | `PATCH /api/preferences` and `/api/preferences/views/:page`, with `preference-schemas.ts`. A write that changes the accounts of the dashboard's trend requests a run of the cash forecast. |
| `forecast-settings-routes.ts` | The user's own `/api/forecast/events` and `/api/forecast/assumptions`, with `forecast-schemas.ts`. |
| `forecast-routes.ts` | `GET /api/forecast`, `GET /api/forecast/days` and `GET /api/forecast/upcoming`, with `forecast-schemas.ts`. |
| `forecast-model-routes.ts` | `/api/forecast/model` and its `/run`, for the user's own runs, with `forecast-schemas.ts`. |
| `recurring-choice-routes.ts` | `/api/forecast/recurring/:id`, the user's own choices on monthly payments, with `forecast-schemas.ts`. |
| `goal-routes.ts` | The user's own `/api/goals`, with `goal-schemas.ts`. |
| `export-routes.ts` | `GET /api/export/bookings` as a CSV attachment. |
| `manual-bank-routes.ts` | `/api/manual-banks`, including `PUT /api/manual-banks/:id/balances`. |
| `manual-account-routes.ts`, `manual-entry-routes.ts` | `/api/manual-accounts` and `/api/manual-accounts/:id/entries`. |

- An `accounts` ID the user cannot read answers the same 404 in the net worth and forecast routes.
- The manual routes share `manual-schemas.ts`, `manual-body.ts`, `manual-json.ts` and `manual-route-failures.ts`. Writes act only on the user's own manual data, while `GET /api/manual-accounts` and the entries read also admit a viewer row.

### Sign-in, access and crypto

| Module | What it holds |
| --- | --- |
| `backend/src/auth/` | The setup, sign-in, registration, OIDC and user administration rules. Registration, local and through OIDC, stays closed until the first admin exists. |
| `auth/current-password.ts` | Confirms the current password for a password change and for `POST /api/auth/oidc/link` under the sign-in throttle. |
| `auth/oidc-client.ts` | Shares one discovery among concurrent flows and remembers a failed one for 30 seconds. |
| `backend/src/access/` | The per-item access check and the share rules. |
| `backend/src/crypto/sealed-text.ts` | The encryption of the FinTS session, the bank login credentials and the OIDC client secret with the session key. |
| `crypto/session-key.ts` | Derives the session key from the `SESSION_KEY` passphrase with Argon2id and a fixed salt. |
| `crypto/tls-verification.ts` | The check with which the server refuses to start while `NODE_TLS_REJECT_UNAUTHORIZED` is set to anything other than `1` or an empty value. |

### Read responses

`backend/src/read-api/` builds the answers of the reads:

| Modules | Answers |
| --- | --- |
| `bank-login-reads.ts`, `bank-login-json.ts` | Bank logins. |
| `net-worth-reads.ts` with `net-worth-items.ts`, `overview-groups.ts`, `manual-groups.ts`, `overview-shapes.ts`, `cash-balance.ts` and `net-worth-json.ts` | The overview, the net worth history and the cash balance. `overview-groups.ts` groups per held login, per bank code for other owned bank items, and per sharer for viewer items. |
| `forecast-reads.ts` with `forecast-input.ts` and `forecast-json.ts` | The forecast reads. `forecast-input.ts` takes the cash and history accounts, today's net worth and the stored balance forecast from one snapshot. |
| `cash-accounts.ts` | No answer of its own: which accounts a forecast may take as cash accounts. The runs of the balance model use it too. |
| `listed-payment.ts` | No answer of its own: the account of a monthly payment in the user's list, for a new choice. |
| `forecast-settings-json.ts` | Planned events and assumptions. |
| `goal-reads.ts` with `goal-json.ts` | The savings goals. |
| `read-json.ts`, `booking-cursor.ts` | The accounts, bookings, balances, runs and depot snapshots, and the cursor of the bookings. |

## Verifier and tests

- `backend/scripts/verify-fints.ts` runs the real reader against the simulated bank. Its last check (`scripts/support/api-check.ts`) uses a bank login through the API server on a scratch database: it adds, lists, tracks and syncs it, switches its automatic sync on for the next minute, ticks the scheduler at that minute, waits for its worker, and presses Done.
- `backend/scripts/check-categories.ts` sorts a user's own choices again, month by month, and prints how much of that was right. It writes nothing. `scripts/support/category-check.ts` walks through the months, and `category-history.ts` reads them, also from a database that has no `source` column yet.
- `backend/scripts/check-forecast.ts` forecasts a user's own past again with the model, the rules and an unchanged balance, and prints how far each was off. It writes nothing. `scripts/support/forecast-check.ts` compares the days, and `forecast-history.ts` reads what release 1.1 stores too.
- `backend/tests/` holds the offline suite. Its tests of the real models need `ML_PYTHON`, and those of the balance model also the fetched model file.
- `ml/tests/` holds the tests of the Python part and one synthetic request per model, which CI also sends through the image.
- `backend/patches/` holds the local `lib-fints` patch and its license.

## Web app

`frontend/` is the web app, a separate Bun package (`package.json`, `bun.lock`) on TanStack Start with React, Tailwind CSS v4 and shadcn/ui (`src/components/ui/`). The [Frontend design guide](frontend.md) holds the design rules: shell, breakpoints, components, states, colour schemes, tokens and formatting. Paths below are under `frontend/`, and `lib/`, `components/`, `hooks/`, `styles/` and `server/` under `frontend/src/`.

### API client and session

| Module | What it does |
| --- | --- |
| `lib/api.ts` | The typed `hc<AppType>` client. |
| `lib/api-errors.ts` | Reads a failure's reason code. |
| `lib/auth-messages.ts` | The user text for an API failure. A few forms replace it for single reasons. |
| `lib/session.ts` | The session, setup and sign-in queries and writes, the move to sign-in or the password change on `signInRequired` or `passwordChangeRequired`, and the reload of a page that was loaded for another user. |
| `lib/safe-redirect.ts` | The `?redirect=` check. |

The frontend takes backend types only by `import type`: `AppType` from `backend/src/http/api`, `ApiReason` from `backend/src/http/api-reasons` and the card layout types from `backend/src/preferences/card-layout`.

- The Biome plugin `lint/no-backend-value-imports.grit` refuses every import, re-export or dynamic `import()` from `backend/` that is not an `import type` statement.
- `tsconfig.json` resolves `hono` types from `backend/node_modules`.

### Server, headers and build

- **`src/server.ts`** is the production server entry. It answers exact hits in the built client files (`server/static-files.ts`) and renders every other page with a fresh CSP nonce (`server/page-headers.ts`, which also gives pages and files the API's other security headers). In dev it passes requests to Start without a CSP.
- **The colour scheme** named by the `fylgja_scheme` cookie (`lib/scheme-cookie.ts`) is rendered as `data-scheme` on `<html>` (`lib/page-scheme.ts`), in production and in dev.
- **`vite.config.ts`** proxies `/api` to `http://localhost:8080` in dev and bundles every dependency into `dist/server/server.js` on build.
- **The page CSP** refuses `<style>` elements without the nonce. Three parts work around that: the toast stands on Radix Toast, the card grid switches off the user-select hacks of react-grid-layout and imports its stylesheet statically in `styles/app.css`, and `components/ui/chart.tsx` sets the series colours of Recharts through the container's `style` attribute.
- **`public/`** holds the tab icon (`favicon.svg`, `favicon.ico`) and the home-screen icon (`apple-touch-icon.png`). Vite copies them into the built client files, and the root route links them.

### Routes and pages

`src/routes/` holds the client-only (`ssr: false`) auth routes (`setup`, `sign-in`, `register`, `change-password`) and the `_app` session gate with the shell's pages:

| Page | Components | Reads, writes and rules in `lib/` |
| --- | --- | --- |
| Dashboard | `components/dashboard/` | `dashboard-reads.ts`, `view-options.ts` |
| Categories | `components/categories/` | `category-reads.ts`, `category-writes.ts`, `assignment-undo.ts` (assigning, confirming and Undo with their toasts), `category-sorting.ts` (the switch and the runs of automatic categories), `goal-tagging.ts`, `spending-accounts.ts` (which accounts the spending figures count), `spending-flow.ts` |
| Forecast | `components/forecast/` | `forecast-reads.ts`, `forecast-writes.ts`, `forecast-model.ts` (the state of the model's runs and the request for one), `recurring-choices.ts` (the choices on monthly payments), `day-transactions.ts`, and `dashboard-reads.ts` for the calendar's days; without I/O `forecast-figures.ts`, `forecast-calendar.ts`, `calendar-entries.ts`, `forecast-tile-line.ts`, `forecast-entry-keys.ts`, `forecast-currency.ts`, `forecast-amount-input.ts`, `return-input.ts`, `event-form.ts` and `event-occurrence.ts` |
| Goals | `components/goals/` | `goal-reads.ts`, `goal-writes.ts`, `goal-match.ts`; without I/O `goal-accounts.ts`, `goal-form.ts` and `goal-figures.ts` |
| Settings | `components/settings/` | See [Settings and administration](#settings-and-administration) |
| Administration | `components/admin/` | See [Settings and administration](#settings-and-administration) |

`components/shell/` holds what every signed-in page shares:

- **One toast at a time:** `lib/toast.ts`, shown by `components/shell/ShownToast.tsx` over Radix Toast in `components/ui/toast.tsx`.
- **Product ID banner:** above the header, `ProductIdBanner.tsx` shows admins a warning while no FinTS product ID is set, from the admin settings read, which only an admin's browser requests.
- **Start page:** `lib/start-page.ts` and `hooks/use-start-page-redirect.ts` open the account's start page when the signed-in app first shows `/`, unless `/` carries a failed link's `error`.
- **Brand mark:** `components/brand/BrandMark.tsx` draws it, and the sidebar and the auth screens show it in a tile of their own. [ICONS.md](../ICONS.md) gives its drawings, sizes and colours.

### Card grid

Dashboard, Categories and Forecast place their cards on the shared card grid, `components/layout/CardGrid.tsx`, built on react-grid-layout. It renders the page's stored layout or, while `layout` is `null`, the `defaultLayout` the read serves (`lib/view-options.ts`).

- **Columns:** from 48rem of `main` content width the cards sit on ten columns. Below, they follow the layout's one-column order (`narrow`). `use-grid-geometry.ts` reads the grid's width from its box, and the gap and that breakpoint from a probe element styled by the page's own container queries.
- **Set heights:** on the ten columns, a card with a height in the layout (`h`) is that many rows high. A row is as high as the gap between cards, and each card takes one more row for the gap (`grid-rows.ts`). Two cards on top of each other therefore end level with one beside them that has their rows and one more. Neither its content nor a new width changes that height.
- **Content heights:** a card without a height, and every card in one column, is as high as its content. `MeasuredCard.tsx` measures that height plus the gap with a `ResizeObserver`. The default layouts have no heights, so a page that was never edited follows its content.
- **Grid units:** react-grid-layout has 1 px rows with no vertical margin, because a measured height is not a whole number of rows. `CardGridBody.tsx` turns both kinds of height into pixels.
- **Containers:** each card is a `card` container (`@container/card`), so the cards' responsive classes follow the card's width rather than the page's.
- **Empty cards:** a card with nothing to show for the user renders nothing and takes no room. Examples are a card on the user's own bookings without an owned bank account, such as Coming up or To sort, and a bound card whose account, depot or category is gone.

Every card stands in the same shell, `GridCard.tsx`. At a set height its header stays in place and the rest scrolls below it:

- **Charts** take the height that is left, down to a smallest height. Classes with the `set-height:` variant (`styles/app.css`) apply only inside a card of a set height.
- **Lists** load as many entries as at the largest size step, and Transactions keeps its pages.
- **Shorter forms** show while the full one does not fit (`card-room.ts`): Net worth without its history, Banks and accounts without the account rows, To sort without its list, and the calendar as a list.
- **The keyboard** scrolls the card, because the scrolling part takes the focus while it has more than it shows.

`lib/card-layout/` holds the layout model:

| Module | What it holds |
| --- | --- |
| `card-types.ts` | The card catalogue of each page: names, limits of width and height, size steps, and the width, height and step of an added card. The frontend owns it, while the backend checks only generic bounds. |
| `card-catalogue.ts` | Which cards can still be added to a layout. The toolbar shows Add card by it, and the dialog lists the cards by it. |
| `shown-card.ts` | Whether a card's height counts where the grid shows it, and the size step it then shows. |
| `clamp.ts` | Moves each stored width, height and step to the nearest value the catalogue allows on read, so a later, tighter limit never invalidates stored data and a save of the read layout passes the backend's checks. |
| `card-items.ts` | Which of the items a page offers for its bound cards a layout still has room for, and whether the page is full, in which case Add card says so. The dashboard's items come from `lib/dashboard-card-items.ts`. |
| `card-steps.ts` | The counts a size step sets: entries, holdings, table rows, month tiles. No edit changes a step, but layouts that 1.1 saved can have any of them. |
| `slots.ts` | The conversion, in both directions, between a stored `y`, a row slot (the card's rank from the top, not pixels), and the grid's measured, compacted positions. |
| `layout-edits.ts` | The edits of the card menu and the keyboard on a draft, each with its live-region sentence. |
| `use-layout-editor.ts` | Edit mode. |

**Edit mode** keeps a draft that the page holds while it is mounted:

- **Start** on the ten columns gives each card without a height the rows that hold it (`use-settled-heights.ts`), so from then on a new width leaves its height alone. In one column the cards get no heights. The measured heights reach the draft only with the first edit on the ten columns, so an edit of the one-column order alone saves none.
- **Done** after an edit saves the cards the grid shows, in the row slots they show at, with the whole view options once through `lib/view-options.ts`. Without an edit it only leaves edit mode, so a never-edited page keeps `layout: null`.
- **Reset layout** saves `layout: null` at once.
- **Cancel** or leaving the page drops the draft.

The controls of edit mode, in `components/layout/` unless a path is given:

| Module | What it does |
| --- | --- |
| `LayoutPanelSection.tsx` | The page panel's Layout section, which starts edit mode through `components/shell/page-layout-edit.ts`. |
| `LayoutToolbar.tsx` | Holds Add card, Reset layout, Cancel, Done and the live region. Add card shows only while the page has a card left to add, also when the page is full; the dialog then says that a card has to go first. |
| `CardEditControls.tsx` | Puts a bar with the move handle and the `CardMenu.tsx` menu above each card, whose content is inert. On the ten columns the bar stands in the gap above the card, so cards that line up while editing still do after Done. |
| `ResizeHandle.tsx` | The two handles on the ten columns. The one on the right edge changes only the width (drag, or Left and Right), the one on the bottom edge only the height (drag, or Up and Down). |
| `use-content-rows.ts` | Measures how many rows a card needs to show everything, for Fit to content in the menu. The card renders once in its full form for that, before the browser paints. |
| `grid-edits.ts` | Turns drags into edits. |
| `use-grid-dialogs.tsx` | Holds Add card (`AddCardDialog.tsx`) and the dialog that changes a bound card's item (`ChangeItemDialog.tsx`). Both choose an item with `ItemPicker.tsx`. |
| `card-edit.ts` | What the edit controls share: the cards being edited, their names and the way an edit reaches the draft. |
| `EmptyLayout.tsx` | A page whose layout shows no card. |
| `use-grid-focus.ts` | Keeps the focus on the control that made an edit, or moves it to Add card or Done when that control has gone. After the last card was added, the focus goes to the menu of that card. When edit mode ends and the focused control has gone, it moves the focus to the docked panel's Edit layout button or the page heading. |

### Dashboard cards

These cards of `components/dashboard/` show data that another page or card shows too:

| Card | What it shows and shares |
| --- | --- |
| Account (`AccountCard.tsx`) | One owned bank account with the overview's balance (and its balance after pending while something is pending), and this month's balance line and newest entries from the dashboard's cash-balance and transactions reads for that account. |
| Depot (`DepotCard.tsx`) | One depot of the overview, shared ones included (`lib/depot-card-depots.ts`), with the overview's value and the holdings of its newest statement. `lib/decimal-text.ts` formats their quantities from the decimal strings. |
| Category (`CategoryCard.tsx`) | One of the user's own categories: this month's figure and the last six months, both from one `GET /api/spending/monthly`, with the Categories page's rules (`lib/spending-accounts.ts`, `lib/spending-shape.ts`, `lib/spending-coverage.ts`) and its Over time chart for that category alone. |
| To sort (`ToSortCard.tsx`) | Counts this month's bookings without a category from the transactions read, lists the newest five at its large size or where they fit, each with its suggested category to accept, and links to `/categories?filter=uncategorized`. |
| Spending this month (`MonthSpendingCard.tsx`) | Share and Ranking for the current month with the Categories page's stored options. It shares `hooks/use-period-spending.ts` (the period's figures), the donut, `SpendingRanking.tsx` (the ranking with its comparison read) and `NoSpending.tsx` with that page's `SpendingCharts.tsx`. |
| Net worth forecast (`NetWorthForecastCard.tsx`) | The forecast at the Forecast page's stored horizon for the dashboard's trend accounts and counted buckets. It shares `ForecastChange.tsx`, `ForecastWithHistory.tsx` (the chart with its history read) and `NoForecast.tsx` with that page, and sends no forecast read for accounts the forecast refuses. |

The last two read the other page's options themselves, so the dashboard does not wait for them.

### Categories page

- **Spending charts:** Share, Ranking, Over time, Map and Flow, and the transactions table, read one period held by the route.
- **Counted accounts:** every read of spending here, in the category manager and on the dashboard asks for the accounts that `lib/spending-accounts.ts` gives: the owned ones without the savings accounts, or all of them when there is no other kind. The category manager waits for the overview, which decides that.
- **Flow:** its nodes come from `lib/spending-flow.ts`, which also takes the transfers per account from `GET /api/spending`, so that both sides add up to Total.
- **Transactions table:** `CategoryCell` shows a row's category, its suggestion and Confirm for an automatic one, and the bulk bar acts on the ticked rows. Undo sends the `source` of each automatic category, so it comes back as automatic. The table waits for the savings goals of its rows (`lib/goal-tagging.ts`), whose controls come from `components/goals/`.
- **Right panel:** `CategoriesPanel` holds the category manager (create, rename, change colour and delete, with this month's figures per category), the automatic categories and the chart option saved through `lib/view-options.ts`.
- **Sorting runs:** `hooks/use-sorting-run.ts` follows them on this page and on the dashboard, for a user with a bank account of their own. It lives on the page, because the panel can close while a run goes. While one goes, `lib/category-sorting.ts` reads the state again every second. When a run has ended or `ranAt` has changed since the last read, the page reads the transactions, the spending and the forecast again.
- **Result of a run:** a toast follows only a run that was asked for on this visit of the Categories page. It shows the figures of the last run that ended, which can be another one. If `ranAt` is still the one from before the request, no run was stored, and the toast says that the bookings could not be sorted.
- **`/categories?filter=uncategorized`:** the route takes the parameter off the URL and starts the transactions table over with that filter in the current month. `hooks/use-arrival.ts` focuses its heading and keeps it in view while the cards above load, until the user acts.

### Forecast page

- **Cards:** the summary with the net worth chart, the month tiles and the calendar of the chosen month read the dashboard's trend accounts. The summary and the tiles also use its counted buckets.
- **Calendar:** it goes back to the forecast's `firstMonth`. `lib/calendar-entries.ts` decides which entries the switch between Recurring and All lets through on the days, in the list and in a day's dialog. A day opens `ForecastDayDialog`. For a day up to today it reads every transaction through `lib/day-transactions.ts` while it is open, and under Recurring it lists only those among the day's recurring entries.
- **Right panel:** `ForecastPanel` holds the horizon, the spending basis with Update forecast, the assumptions, the monthly payments and the planned events. The horizon, the calendar's choice of entries and the panel state are saved through `lib/view-options.ts`.
- **Monthly payments:** a choice shows at once. When its write ends, the page reads the forecast, the calendar and Coming up again.
- **Runs of the forecast model:** `hooks/use-forecast-run.ts` follows them on this page and on the dashboard. It lives on the page, because the panel can close while a run goes. While one goes, `lib/forecast-model.ts` reads the state again every second. When a run has ended, the page reads the forecast again.
- **Result of a run:** a toast follows only a run that was asked for on this visit of the page. The API does not say when the last run ended, so a server restart during such a run also ends in "Forecast updated".
- **Runs that the page did not ask for:** the page reads the state again after a bank run (`hooks/use-refresh-after-runs.ts`) and after a saved change of the dashboard's trend accounts, because the server then starts a run of the model.

### Goals page

The board shows the active and the archived goals with their cards. Dialogs add, change and delete them, and one lists a goal's bookings, confirms and removes their tags and starts a run that tags more.

The state of the last run on a goal lies in the query cache (`lib/goal-match.ts`). While one goes, the goal's card reads it every second, because the dialog can close meanwhile. The read that finds it ended first reads the goals and the transactions again.

### Settings and administration

**Preferences:** `lib/preference-change.ts` saves every change to the account's preferences (`PATCH /api/preferences`) in one mutation scope.

- Instant changes, such as theme, scheme, the display switches and the start page, show at once and roll back to the last confirmed preferences on the last failure. Form saves show when confirmed.
- A page's view options are saved through `lib/view-options.ts` instead, in one mutation scope per page.
- `next-themes` sets the `dark` class. `components/shell/AppearanceSync.tsx` keeps theme, scheme and cookie in line with the account's preferences.

**Profile tab:**

- `lib/profile-save.ts` saves only the changed parts: the name to `PATCH /api/profile`, then language and week start through the shared preference save. A failed part is named and keeps its value.
- `lib/photo-file.ts` checks a photo in the browser (PNG or JPEG, at most 2 MiB). `lib/profile.ts` saves or removes it and builds every avatar's `/api/profile/photo?u=<user id>&v=<n>`.

**Banks and sync tab** (`components/settings/banks/`): `BankConnections` shows the bank logins first, then the user's own manual banks and any owned accounts without a bank.

| Module | What it does |
| --- | --- |
| `BankLoginRow` | One bank login with its sync state, primary action, menu and dialogs. |
| `lib/bank-login-actions.ts` | Its writes. The username and PIN stay only in the variables of `gcTime: 0` mutations inside the open dialog. |
| `lib/bank-logins.ts` | The one bank-login list that the header sync menu, the sidebar, the tab and the dashboard share, read again every 2 s while any login has a run. |
| Choose accounts | Waits for the listing its opener started and tracks entries or, after a confirmation, stops tracking them. |
| `ImportHistoryDialog` | Imports a bank's CSV export into one tracked account. It is offered in Choose accounts, beside a tracked account that has not synced yet, and in the bank login's menu. |
| `lib/history-import.ts` | Refuses a file over 2 MiB before sending, sends the file as base64 of its exact bytes and keeps it only in the variables of a `gcTime: 0` mutation inside the open dialog. |
| `ManualBankRow`, `lib/manual-banks.ts`, `lib/manual-groups.ts` | One manual bank, or the owned accounts without a bank, with its dialogs. |
| Update balances | Reads typed amounts with `lib/amount-input.ts` into minor-unit strings without floats, using the separators with which the user's locale writes that currency. |

**Admin pages** under `/admin` (Instance settings and Users) are for admins only:

- The `/admin` route reads the user in `beforeLoad` and answers the root not-found page to a signed-in user who is no admin, before any admin read. `lib/session.ts` reads the user again and rechecks the routes on `adminRequired`.
- `lib/admin-settings.ts` saves one part of the instance settings at a time and keeps the OIDC client secret only in the variables of a `gcTime: 0` mutation.
- `lib/admin-settings-input.ts` repeats the server's field checks, so a typo gets a field message.
- `lib/admin-users.ts` holds the user list and the user actions, and keeps a temporary password only in the answer of a `gcTime: 0` reset.

### Focus

`hooks/use-opener-focus.ts` returns focus to a dialog's opener. When the opener is gone, `hooks/focus-return.ts` provides the section fallback: the card heading in `BankConnections`, the dashboard's `AccountsCard`, `SingleSignOnSettings`, `UserList`, `CategoryManager` and the forecast panel's `PlannedEvents`, and the Add goal button of the Goals board.

The forecast panel's `MonthlyPayments` moves the focus itself when a choice takes a row away. `hooks/use-row-focus.ts` keeps the focus in the transactions table and the To sort card when a write takes a row's control away, until the reads after that write have ended.

`TransactionsCard` keeps a second `useRowFocus` for the controls in `TransactionDialog`. `hooks/use-open-transaction.ts` holds the transaction it shows: the list's entry while the list has it, and after that the last one with the choices saved since. A pending entry stays as it was opened. `hooks/use-escape-by-focus.ts` gives Escape to the dialog or to the toast, whichever has the focus.

### Colours

`styles/app.css` holds the design tokens and the seven colour schemes. In `src/`, only it and `lib/colour-schemes.ts` name a scheme.

A category has an exact sRGB colour, `#rrggbb`, which the API stores and every scheme shows unchanged. The `bg-category` utility draws it from a per-element `--category-colour`, with a line in `--category-outline`.

| Module | Responsibility |
| --- | --- |
| `components/categories/slice-style.ts` | The paint of a slice in the charts, the tint under text and the order in which touching slices paint. |
| `lib/colour-space.ts` | Converts between hex and the hue, saturation and brightness of the picker. |
| `lib/colour-draft.ts` | What a form holds while the colour is edited. |
| `lib/colour-names.ts` | Names a colour for screen readers. |
| `lib/new-category-colour.ts` | Chooses the colour that a new category starts with. |

### Lint and tests

- **Lint** is Biome plus Oxlint running only the six `@shadcn/lint` rules (`.oxlintrc.json`).
- **`tests/`** holds the Playwright suite (Chromium) against the production build served by `tests/support/serve-built.ts`. `tests/support/mock-api.ts` answers every `/api/` request from fixtures typed through `AppType`.
- **`tests/contrast.spec.ts`** checks a list of colour pairs against the [contrast rules](frontend.md#contrast-rules), for every scheme in light and dark.
- **`tests/screenshots/pages.ts`** draws the pictures in `docs/screenshots/` from the same mocked API on a fixed day. `bun run screenshots` runs it with its own Playwright config; the suite never does.

## Container image and Compose

**`Dockerfile`** builds the frontend in a `frontend-build` stage on the same pinned image and copies only its `dist/` to `/app/frontend`, which `FRONTEND_DIR` names in the image. The API server is its entrypoint, and Compose's `command` passes it arguments such as `--debug`. It creates `/config` owned by `bun`, mode 0700.

**The `ml-build` stage** installs the locked Python packages into `/app/ml` with a pinned `uv`, without the development packages. It deletes the `tests` folders of the packages and the C++ headers and tests of PyTorch, fetches the model file with `ml/fetch-model.sh`, and makes everything readable for every user. The final stage installs Debian's `python3` and copies `/app/ml`, whose interpreter `ML_PYTHON` names in the image.

**`docker-compose.yml`** starts two services:

- **`app`** names the published image `ghcr.io/shochraos/fylgja:latest` beside `build: .`. On `up` without a local image, Compose pulls it and builds only when the pull fails. The service runs with `.env`, publishes the API and the web app on `127.0.0.1:8080` and mounts the `config` volume at `/config`.
- **`postgres`** starts by default with the password from `DATABASE_PASSWORD`. For an own server, a git-ignored `compose.override.yaml` sets `postgres: profiles: [disabled]`.

The `app` service runs read-only, without capabilities, with `no-new-privileges` and an init process. It gets `stop_grace_period: 40s` so the server's waits, up to 5 seconds for a sorting or a forecast run and then up to 30 for running bank login runs, fit before Docker kills it; keep it that way. `.env.example` is the template for `.env`, with the two required settings and `PUBLIC_URL`.

## CI, publishing and the flake

### Backend workflow

`.github/workflows/backend.yml` runs the backend checks against a PostgreSQL service. Before the backend tests it installs the locked Python environment with `uv`, fetches the balance model into it and checks the format, the lint rules and the tests of `ml/`. The backend tests use that environment through `ML_PYTHON`. Its verifier step uses `DATABASE_*` settings. Two more jobs, which do not wait for these checks, build and run the image.

**The `docker` job:**

1. It writes a throwaway `.env` with a special-character `DATABASE_PASSWORD` and a passphrase, builds the image, starts the PostgreSQL container and runs the synthetic verifier in the image against it.
2. It starts the API server on the still empty `finance` database, runs first-run setup and checks that the account list is empty.
3. It starts both containers again as user `99:100` on bind-mounted folders that belong to that user, and checks that the server answers and that `config.yaml` belongs to it.
4. It starts an own PostgreSQL server on a user-created network, points the app at it through `compose.override.yaml` and `DATABASE_*`, and runs setup there.

**The `podman` job** runs the same image under rootless Podman without the verifier. It starts the PostgreSQL container without waiting for it and the API server right after, checks the API server the same way and repeats the steps for another user and for the own server. The app's own database wait stays covered this way, without Compose healthchecks.

Both jobs also send `ml/tests/category-request.json` through the category model and `ml/tests/balance-request.json` through the balance model in the image, right after the build and again as user `99:100`. They check that `GET /` answers HTML with a nonce CSP while `/api/health` still answers JSON. Cleanup steps always run and keep going after a failed command.

### Frontend workflow

`.github/workflows/frontend.yml` installs the backend and frontend dependencies, typechecks, lints, installs Chromium for Playwright and runs `test:e2e`.

### Publishing

Both workflows run on pull requests and as reusable workflows called by `.github/workflows/publish.yml`. That one runs on pushes to `main` and on `v*` tags and, after both pass, builds the amd64 image and pushes it to GHCR.

- Only its `publish` job has `packages: write`. The workflow guard allows that permission for no other job and refuses an `if:` on it.
- `.github/scripts/image-tags.sh` maps the ref to the tags: `main` to `latest`; `vX.Y.Z` to `X.Y.Z`, plus `release` when it is the highest stable version; a pre-release only to its own tag.
- A `main` run pushes `latest` only while its commit is still the head of `main`.

### Flake

`flake.nix` defines two things:

- **The documentation package:** `README.md` with its two pictures from `docs/logo/`, the guides in `docs/`, the page pictures in `docs/screenshots/` and `LICENSE`.
- **The development shell.** It brings Python 3.13, `uv`, `ruff`, and `curl` for `ml/fetch-model.sh`. `ML_PYTHON` names a wrapper that runs the `ml/.venv` of the checkout you are in, with the C++ library that the packages need on Nix. The shell sets `PLAYWRIGHT_BROWSERS_PATH` (Chromium only), `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS` and `FYLGJA_PLAYWRIGHT_FONTCONFIG` only while nixpkgs' Playwright equals the `@playwright/test` pin in `frontend/package.json`. Otherwise it sets `FYLGJA_PLAYWRIGHT_MISMATCH`, which makes `playwright.config.ts` refuse to run.
