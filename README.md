# Finance Tracker

## Summary

A personal financial planner for ING Deutschland accounts. The backend has a read-only ING FinTS adapter and stores bookings, balances and sync state in PostgreSQL. An owner-run live check reads one closed period from your own accounts. An offline verifier runs the same reader against a simulated ING bank. Unattended sync is unverified, and there is no dashboard yet.

## Installation

### Docker

The live check runs in a container. You need Docker with Compose 2.20 or later, or rootless Podman with `podman compose`. With Podman, enable its API socket once with `systemctl --user enable --now podman.socket`; `podman compose` must use Docker Compose 2.20 or later as its provider. The commands below use Docker; with Podman, replace `docker` with `podman` in every command. All commands run from the repository root.

Create your private configuration file from the template. `.env` is ignored by Git and must stay on your machine:

```sh
cp .env.example .env
chmod 600 .env
```

Open `.env` in a text editor and replace every placeholder, so that your values never become shell commands or land in your shell history. The live check refuses the placeholder IBAN and the placeholder key.

- `FINANCE_TRACKER_ACCOUNTS` lists the ING accounts to read, as `name=IBAN` entries separated by commas, for example `my-giro=DE…,my-extra=DE…`. It takes 1 to 10 entries. Each name is a stable local name for that account; keep it unchanged once any command has used it, and use each name and each IBAN only once. Each IBAN must be an ING IBAN, such as a Girokonto or an Extra-Konto; the live check verifies the ING bank code and checksum before it asks for anything. Run the [`accounts` command](#live-check-on-your-own-machine) to see which accounts your login can read.
- An older `.env` with `FINANCE_TRACKER_ACCOUNT_KEY` and `FINANCE_TRACKER_IBAN` still works and is read as a list with one entry. Set either `FINANCE_TRACKER_ACCOUNTS` or that pair, not both. When you switch to `FINANCE_TRACKER_ACCOUNTS`, use your old `FINANCE_TRACKER_ACCOUNT_KEY` value, exactly as written, as the name of that account. A new name for an IBAN that the database already knows, from any earlier command, is refused with `failed (accountKeyMismatch)`.
- `FINANCE_TRACKER_DEPOTS` lists the ING securities depots for the [`depot` command](#live-check-on-your-own-machine) as `name=depot number` entries. Delete the line if you have no depot; the other commands do not need it.
- `FINANCE_TRACKER_PRODUCT_ID` is the application's registered FinTS product ID.
- `FINANCE_TRACKER_SESSION_KEY` encrypts the FinTS session stored in the database. Generate it with `openssl rand -base64 32` and paste the output. Read [the session key](#the-session-key) before you lose or change it.
- `POSTGRES_PASSWORD` is the password of the bundled database. Generate it with `openssl rand -hex 24`. Hexadecimal characters keep the connection URL valid.
- `DATABASE_URL` tells the live check where its database is. For the bundled database, keep `postgres://finance:CHANGE_ME@postgres:5432/finance` and replace `CHANGE_ME` with the same password as `POSTGRES_PASSWORD`.
- `COMPOSE_PROFILES=bundled-db` makes every `docker compose` command include the bundled database, so `docker compose run` starts it.

Your ING username and PIN never go into `.env`. The live check asks for them at hidden prompts on every read.

Start the bundled database:

```sh
docker compose --profile bundled-db up -d postgres
```

It runs in its own container and keeps its data in the `postgres-data` volume, which Compose names after the project, for example `finance-tracker_postgres-data`. It publishes no port, so only the other containers of this project can reach it, under the name `postgres`. `docker compose --profile bundled-db down` stops it and keeps the volume. Adding `--volumes` to that command deletes all saved bookings.

The live check waits up to 30 seconds for the database before it reports that the database is unavailable. This applies to the bundled database and to an [external database](#external-database).

PostgreSQL reads `POSTGRES_PASSWORD` only when it creates the volume for the first time. Changing the value in `.env` later does not change the password. To change it, set the new password in the database first, then put it into both `POSTGRES_PASSWORD` and `DATABASE_URL`. Open an interactive `psql` session:

```sh
docker compose --profile bundled-db exec postgres psql -U finance -d finance
```

At the `finance=#` prompt, type `\password finance`, enter the new value twice at the hidden prompts, for example from `openssl rand -hex 24`, then type `\q`. The password never appears on a command line or in your shell history.

The app container runs as an unprivileged user with a read-only file system, no Linux capabilities and no privilege escalation. Ctrl-C and `docker stop` reach the command through a small init process.

Build the image with `docker compose build app`. Rebuild it after every `git pull`. The image contains the backend, its production dependencies with the patched `lib-fints`, and the database migrations. Every start applies pending migrations before the command runs.

### External database

You can use your own PostgreSQL server instead of the bundled one. Set `DATABASE_URL` in `.env` to a database on that server, remove the `COMPOSE_PROFILES` line and do not start the `bundled-db` profile. Compose still reads the whole file, so keep `POSTGRES_PASSWORD` set to any non-empty value; it is otherwise unused. Each start applies the migrations, and the migration tool first runs `CREATE SCHEMA IF NOT EXISTS "drizzle"`. The role in the URL therefore needs the `CREATE` privilege on the database itself, not only on a schema, on every start, and must be allowed to create tables in that database. Inside the container, `localhost` is the container itself, so use a host name or address that the container can reach.

### Development

With Nix flakes enabled, enter the development environment from the repository root:

```sh
nix develop
```

If you use direnv, run `direnv allow` from the root to load the same shell automatically. In this environment, plain `nix build` at the root silently replaces `result/` with an ordinary, writable directory, even if Nix already built the package. The package contains only this README and the license. Keep your own files out of `result/`. Other Nix invocations work as usual.

Install the backend dependencies in that shell:

```sh
cd backend
bun install --no-env-file --frozen-lockfile
```

Run the same command again after every `git pull`. The backend patches one dependency, and pulling alone leaves the previous patched copy in `node_modules`.

The backend uses Biome for lint and formatting. Run `bun run --no-env-file lint` from `backend/` to run the same check as CI.

The tests need PostgreSQL. In the development shell, `bun test --no-env-file` starts a throwaway PostgreSQL cluster in the temporary directory and removes it afterwards. To use an existing server instead, set `FINANCE_TRACKER_TEST_DATABASE_URL` to an administrative connection URL. The tests then create and drop their own `ft_test_` databases on that server, so its role needs the `CREATEDB` privilege.

## Usage

Run `bun run --no-env-file verify:fints --mode=synthetic` from `backend/` in the development shell. The verifier starts with two identical purchases, then reads the same period after a one-cent refund. It should add two bookings, then one, then none on replay, and the database then holds three bookings. All displayed rows and balances are invented. An interrupted or incomplete read or a failed commit must leave the saved checkpoint unchanged. A passing run does not establish that ING will return the same data or allow unattended access.

Without `DATABASE_URL`, the verifier starts its own throwaway PostgreSQL cluster in the local temporary directory and removes it afterwards. If `TMPDIR` points into a shared checkout, choose a private local temporary directory instead. With `DATABASE_URL` set, the verifier uses that server instead: it creates and drops its own `ft_test_` databases there and never touches other databases. That role needs the `CREATEDB` privilege. Point it at a test server, not at the database that holds your bookings.

The verifier never contacts ING. For a separately authorized owner-local integration, compose `createIngConnection(profile, createIngTransport())` with `syncLogin` and a `PostgresAccountStore`. The profile takes the application's registered FinTS product ID, the online-banking username and password, and up to ten accounts, each with a local account key and an ING IBAN. Provide login inputs from your own local secret storage, not from command-line arguments, Git, or a shared `.env` file.

`syncAccount` saves the bookings in the window, the booked balance, the new checkpoint and the account's pending entries in one database transaction. If the database refuses those writes, it returns `deliveryFailed`, and neither the bookings, the checkpoint nor the saved pending entries change. If the connection is lost or the final COMMIT fails, the outcome is unknown: the command reports `failed (stateWriteFailed)`, and the next command returns `recoveryRequired` with `interruptedRun`. Follow the [recovery steps](#interrupted-runs). Bookings are stored as an insert-or-update by `id`.

Sync matches bookings by booking date, value date, amount and currency. It updates changed descriptions or bank references under the matched ID. Bookings with the same key get distinct IDs. Sync matches unchanged text first, then assigns the remaining IDs in read order. If two same-key bookings both change text, their IDs can swap. If a different booking replaces one with the same key, sync can treat that as a text edit. IDs also depend on the account key: use a stable key that no other account in the same database uses.

If the reader throws, sync saves nothing, leaves the checkpoint unchanged and returns `failed` with `readerThrew`. If the process stops during a read, the database keeps a record of the unfinished run, and the next sync returns `recoveryRequired`. Follow the [recovery steps](#interrupted-runs) below.

After `deliveryFailed`, retry the same window. Once a checkpoint exists, a window that starts after it returns `incomplete` with `windowSkipsCheckpoint`. Before the first successful sync, nothing enforces this. Retrying with the same bookings in the same order assigns the same IDs. Retry before the dates fall outside the bank's lookback period.

The reader requests closed booking dates within the period the bank advertises. It accepts MT940 and CAMT.052.001.08 statements that identify the requested account, reconcile their booked balances and cover the requested end date. It also checks the list of pending entries that can come with a statement (MT942, or camt.052 entries with status `PDNG`), and a damaged pending list fails that account's read. A later balance does not prove that missing statement days were empty. If approval is required, the reader stops without submitting or polling for a TAN. A `9xxx` reply during login halts authentication. An unreadable login reply also halts authentication. Sync won't try again until you [reset authentication](#interrupted-runs). [ING's FinTS help](https://www.ing.de/hilfe/log-in/fints/) distinguishes the Girokonto's 90-day transaction lookback from the separate requirement to log in to online banking every 90 days. A successful read alone does not prove unattended sync: compare an initial read locally, then repeat from a fresh process after a new booking appears.

### Live check on your own machine

The live check has six commands: `read`, `accounts`, `depot`, `import`, `reset-auth` and `recover`. Its messages name only the command. With Docker, run a command as `docker compose run --rm -it app <command>`. In the development shell, run it from `backend/` as `bun run live-check <command>`; it reads the same variables from your environment as Docker reads from `.env`.

The live check reads one closed period from every configured ING account with one login and saves the bookings and the booked balance of each account to the database. Run it by hand in a terminal on your own machine. `read`, `accounts` and `depot` ask for your ING username and PIN at hidden prompts, so they need an interactive terminal: always pass `-it` to `docker compose run`. They refuse to read from pipes, files or CI, or whenever the `CI` variable is set. `import`, `reset-auth` and `recover` never prompt or contact ING. CI never runs `read`, `accounts` or `depot`; it only imports a synthetic file.

The first `read` or `accounts` after upgrading to this version logs in as a new installation, and ING registers it as a new device once. The upgrade discards the saved FinTS session because sessions are now kept per login, not per account. It keeps your bookings, balances, checkpoints and any login halt.

`accounts` logs in and lists the accounts that ING shows for your login, without reading bookings or balances. It needs `FINANCE_TRACKER_PRODUCT_ID`; configured accounts are optional. It prints one line per account in ING's order, for example:

```text
account 1: type=CheckingAccount currency=EUR iban=listed statements=yes balance=yes depot=no supported=yes configured=my-giro
```

`type` is the account category that ING states, or `absent`. `currency` is `EUR`, `other` or `absent`. `iban` is `listed` when ING lists the IBAN with the account, `sepa` when ING returned it on request, and `absent` otherwise. `statements`, `balance` and `depot` say whether ING lists statement, balance and securities orders for the account. `supported` says whether `read` can read it. `configured` is the name from `FINANCE_TRACKER_ACCOUNTS` whose IBAN matches, the name from `FINANCE_TRACKER_DEPOTS` whose depot number matches, or `no`. The lines use only these fixed labels and your own account names: they never show your login, IBAN, account number, account holder, product name or amounts. After the list it prints `Saved the FinTS session.`

`depot` reads the holdings of your ING securities depots (Depot) with the same login and saves each complete read as a snapshot in the database, apart from the bookings. Earlier snapshots stay. It needs `FINANCE_TRACKER_DEPOTS` in `.env`: the depots to read, as `name=depot number` entries separated by commas, for example `my-depot=1234567890`. It takes 1 to 10 entries. Each name is a stable local name for that depot; keep it unchanged once `depot` has used it, and use it for no account in `FINANCE_TRACKER_ACCOUNTS`. The depot number has up to 10 digits; ING online banking shows it with your depot. `accounts` marks the entry of a depot with `depot=yes` and, once the depot number in `FINANCE_TRACKER_DEPOTS` matches it, with `configured=` and your depot name, but never shows its number. Run `accounts` after adding the depot to check the number before the first `depot`: your depot name must appear on the line with `type=SecuritiesAccount` and `depot=yes`. `read` and `accounts` work without `FINANCE_TRACKER_DEPOTS`, and `depot` works without configured accounts. Run it as:

```sh
docker compose run --rm -it app depot
```

It reads the depots in the order of `FINANCE_TRACKER_DEPOTS` and prints one line per depot, starting with its name, for example `my-depot: complete: 4 holdings on 2026-01-30.` with the number of holdings and the date of ING's statement. After the lines it prints `Saved to the database.` if at least one depot was saved. A depot that fails prints its result and reason like `read`, for example `my-depot: incomplete (depotInvalid)`. If one depot fails for a reason that concerns only that depot, such as a depot that ING does not list for your login or a statement that fails the checks, nothing is saved for that depot and the command continues with the next one. If the login is refused, approval is required, or the connection to ING fails, it stops, and every remaining depot prints `not read`. If the login is already halted, busy or waiting for `recover`, `depot` prints one line without depot names and reads nothing. If saving a depot fails, it prints `deliveryFailed` and `Saving that depot failed. Nothing was saved for it.` The command exits successfully only when every depot was saved. It never prints your login, depot number, securities, quantities, prices or amounts. A depot read never moves the checkpoint of an account. If you have no depot, delete the `FINANCE_TRACKER_DEPOTS` line from `.env`. An invalid depot list stops every command, not only `depot`, until you fix it, like an invalid account list.

If a depot ends with `depotInvalid` or `depotIncomplete`, run `depot --diagnose` once, as described in [Sync diagnostics](#sync-diagnostics). Its trace has an `mt535` line for that depot only when the layout check of ING's statement stopped. If the trace has no `mt535` line, the layout was fine and the numbers, dates or currencies did not fit, for example a total that differs from the sum of the holdings, a value in a currency other than euro, or a statement date in the future. Running `--diagnose` again then shows nothing more.

If you used the earlier file-based version, import its `bookings.json` once before your first read in the database, so that the saved bookings keep their IDs. The import sets the checkpoint to the date of the last booking in the file, not to the end of your last read. The earlier FinTS session is not imported: the first read in Docker logs in as a new installation, and ING registers it as a new device. Mount the file read-only into the container and pass its path inside the container:

```sh
FILE="$HOME/.local/state/finance-tracker/ing-live/bookings.json"
COPY="$(mktemp -d)"
install -m 644 "$FILE" "$COPY/bookings.json" && docker compose run --rm -it -v "$COPY/bookings.json:/import/bookings.json:ro" app import --file=/import/bookings.json
rm -r "$COPY"
```

Set `FILE` to the absolute path of your file. The earlier version saved the file readable only by you, so the commands copy it into a new private temporary directory and make the copy readable. The container's own user can then read it on Docker and Podman, while the private directory keeps it from other users of this machine. On hosts with SELinux enforcing, such as Fedora, change `:ro` to `:ro,Z` so the container may read the copy. `install` stops with an error if the path is wrong, before the container starts. `rm -r` removes the copy afterwards. The command prints how many bookings were new and how many were already saved, followed by `Start the next read on or before YYYY-MM-DD.` with the checkpoint date. Start your next `read` with `--from` on or before that date; a later start returns `incomplete` with `windowSkipsCheckpoint`. It refuses a file whose account key is not configured, whose saved account has another IBAN, that has bookings after the saved checkpoint, or that disagrees with bookings already saved, and then imports nothing. Running the same import again adds nothing.

Run the first-run safety step with a closed window within the last 90 days, replacing both dates with real ones (`--from` on or before `--to`, both before today). Wait for the `ING username:` prompt and type a dummy username such as `test`. At the `ING PIN:` prompt type a few dummy characters and press Ctrl-C. Do not enter your real PIN until both of these happened: the command printed `Cancelled. Nothing was sent to ING.`, and nothing you typed appeared on screen.

```sh
docker compose run --rm -it app read --from=YYYY-MM-DD --to=YYYY-MM-DD
```

Then run the same command again and enter both real values. It reads the configured accounts in the order of `FINANCE_TRACKER_ACCOUNTS` and prints one line per account, starting with the account's name, for example `my-giro: complete: 12 bookings from 2026-01-01 to 2026-01-31, 3 new, 2 pending.` After the lines it prints `Saved to the database.` if at least one account completed. If one account fails for a reason that concerns only that account, such as an unsupported account or a statement that does not reconcile, the command continues with the next account; that account's checkpoint stays where it was. If the login is refused, approval is required, or the connection to ING fails, it stops, and every remaining account prints `not read`. If the login is already halted, busy or waiting for `recover`, `read` prints one line without account names and reads nothing. The command exits successfully only when every account completed. It never prints your login, IBAN, amounts or booking text. Compare the saved bookings and the booked balance with online banking.

Pending entries (Vormerkposten) are payments that ING has noted for the account but not yet booked. If ING sends them with the statement, the result line counts them as `pending`. Each complete read replaces the saved pending entries of that account, also when ING sends none. They are saved apart from the bookings, never count toward the bookings or the booked balance, and do not move the checkpoint. `import` leaves saved pending entries untouched.

To check an overlapping read, wait for a new booking and for its booking day to close. Then read a window that overlaps the previous one and ends on or after that day. That account should report 1 new. Run the same window again. Every account should report 0 new.

If ING asks for approval, the command stops without submitting anything. If the login is refused, it halts authentication for the login, which covers every configured account. Check your login in online banking, then run `reset-auth`. Neither `reset-auth` nor `recover` contacts ING.

If an account ends with `pendingInvalid` or `pendingIncomplete`, ING's list of pending entries for that account was damaged or incomplete. Nothing was saved for that account and its checkpoint did not move. Read again later. If it repeats, run the read once with `--diagnose` as described below. For these two reasons the trace shows the exchanges with ING but no `failed stage:` line.

If the banking library itself cannot read ING's list of pending entries, the account ends with `unexpectedError` instead. Nothing is saved for that account, the command stops, and every remaining account prints `not read`. With `--diagnose`, the `failed stage:` line then names an `mt942` label or `camtPending`, as described below.

If a read fails and the reason does not explain why, do not retry right away. A login refusal that the command cannot match to its request can end as `failed (replyUncorrelated)` without halting authentication, so the next run logs in again. First confirm in online banking that your account is not locked and that your username and PIN are correct. Then run the same `read` command once more with `--diagnose` added after the dates. This is a real login attempt. After the usual result lines it prints one trace for the whole run, with one line per exchange with ING and, if a reply-correlation check failed, the name of that check. When the command checks the selected account, it also prints an `account` line: the account type as a category (for example `CheckingAccount`, or `absent` if ING does not state one), `typeRule=ok` or `typeRule=unsupported` for whether this program reads that type of account (a savings account, or an account whose type ING does not state, needs the balance and statement orders listed), whether the IBAN, currency, bank and account number matched, and whether ING lists the balance and statement orders for the account. If the result is `unexpectedError`, the trace ends with a `failed stage:` line, followed by an `mt940` line when ING's statement layout was not accepted, or by an `mt942` line when the layout of its MT942 list of pending entries was not accepted. The `failed stage:` line names the last step the read had started (`synchronization`, `discovery`, `statement` or `balance`) and a fixed label for where the error came from, for example `mt940Frame` when ING's statement layout was not accepted, `library` for the banking library or `reader` for this program. For the list of pending entries that the banking library did not accept, the label is `mt942Frame`, `mt942Statement`, `mt942Field` or `mt942Other` for ING's MT942 layout, or `camtPending` for its camt format. After `mt940Frame` it prints one more line starting with `mt940`, and after `mt942Frame` one starting with `mt942`: the statement and line number in ING's statement data or MT942 pending data where the layout check stopped, the total line count, the rule that failed (for `mt942` this can be `floor`), the kind of that line and of the line before it (a field tag such as `:86:`, or `blank`, `dash`, `dashText`, `colonText`, `text` or `none`) and the kind of line endings. If a text line itself starts like a field tag, that prefix of up to 5 characters can appear, but never values, amounts or other text; a value it cannot confirm is shown as `unknown`. Apart from the check names, the `account` line, the `failed stage:` line and the `mt940` and `mt942` lines, which use only fixed labels, tag-like prefixes and line counts, the trace shows only the message structure and numeric ING codes. It never shows your login, IBAN, account number, amounts, booking text, the amounts or text of pending entries, ING's answer texts or error messages. Use it for one run, not routinely.

### Interrupted runs

`busy` means another live check is using the same login. The authentication halt and the saved FinTS session belong to the login, not to a single account, so they apply to every account read with it. If a `read`, `accounts` or `depot` run stopped without finishing, for example because the container was killed, the next command returns `recoveryRequired` with `interruptedRun` for the whole login, even if only one account was being read. Run `recover`. `Recovered.` means every unfinished run of the login's accounts was closed, the previous checkpoints still apply and authentication is halted for the login. Then run `reset-auth`, which lifts the halt for the login, before the next read. Do not delete rows from the database to force a retry.

`failed (stateUnreadable)` means the saved bookings or checkpoint could not be read. Nothing was changed. If it repeats, restore the database from your latest backup, as described in [Backups](#backups). The next read must start on or before the restored checkpoint, so use a backup from the last 90 days.

### Backups

The bookings, balances and checkpoints exist only in the database. Back it up with `pg_dump`. For the bundled database:

```sh
(umask 077; docker compose --profile bundled-db exec -T postgres pg_dump -U finance -d finance --format=custom > finance-backup.dump)
```

Delete or move an older `finance-backup.dump` first: the shell writes into an existing file without changing its permissions, so only a new file gets the private permissions.

Store the dump privately: it contains your bookings in plain text and the encrypted FinTS session. To restore it into the bundled database, stop any running live check first:

```sh
docker compose --profile bundled-db exec -T postgres pg_restore -U finance -d finance --clean --if-exists < finance-backup.dump
```

For an external database, run `pg_dump` and `pg_restore` against your own server. A restored database needs the same `FINANCE_TRACKER_SESSION_KEY` as the one it was dumped from.

### The session key

`FINANCE_TRACKER_SESSION_KEY` encrypts the FinTS session that ING assigned to this installation. The live check refuses to start without a valid key. Keep a copy of `.env` with your backups.

If the key is lost or changed after a read, the stored session can no longer be decrypted. `read`, `accounts` and `import` then end with `failed (sessionUnreadable)`. Your bookings, balances and checkpoint are not encrypted and stay intact. First try to put the previous key back into `.env`, for example from the copy you keep with your backups. If the previous key cannot be restored, put a new key into `.env` and run `reset-auth`, then try again. Here, `reset-auth` clears the stored session and any login halt, and nothing else. When the session can be decrypted and no login halt is set, it changes nothing. The next read logs in as a new installation, and ING registers it as a new device.

`failed (sessionFormatUnknown)` means a newer version of the app saved the session or the stored session is damaged. Plain `reset-auth` refuses to discard it. Update the app first. If it is already current, run `reset-auth --discard-session`. It discards any stored session and any login halt, and keeps your bookings, balances and checkpoint. The next read logs in as a new installation, and ING registers it as a new device.

### Sync diagnostics

Every non-complete reader result and every sync failure carries a fixed `reason` code. `busy` has no reason, and `authHalted` has one only if the current run caused the halt. Log `kind` and `reason` rather than entire results, which may contain banking data.

`depot --diagnose` prints the same trace as `read --diagnose` after the result lines. It adds an `mt535` line only when the layout check of ING's securities statement (MT535) stopped, which ends that depot with `depotInvalid` or `depotIncomplete`. The line follows that depot's exchanges with ING, so with several depots it can stand in the middle of the trace, once for each depot whose layout check stopped. A depot that ends with one of these reasons for another cause, such as a total that does not add up, a value in a currency other than euro or a statement date in the future, gets no `mt535` line. The line has this form:
`mt535 line=<n> of=<n> expected=<rule> kind=<line kind> previous=<line kind> endings=<endings>`
It names the line number where the check stopped, the total line count, the rule that failed (`genl`, `sequence`, `page`, `safekeeping`, `date`, `holding`, `quantity`, `price`, `value`, `total`, `text` or `end`), the kind of that line and of the line before it (a field tag such as `:16S:`, or `blank`, `dash`, `dashText`, `colonText`, `text` or `none`) and the kind of line endings (`crlf`, `lf`, `cr`, `mixed` or `none`). If a text line itself starts like a field tag, that prefix of up to 5 characters can appear as its kind, but never values or other text; a value it cannot confirm is shown as `unknown`. It discloses only these line numbers, fixed labels and tag-like prefixes: never your depot number, securities, ISINs, quantities, prices, amounts or ING's statement text.

| Area | Reasons |
| --- | --- |
| Inputs and checkpoint | `invalidProfile`, `invalidWindow`, `invalidSession`, `windowSkipsCheckpoint`, `accountKeyMismatch` |
| Transport and FinTS dialogue | `transportFailed`, `replyMalformed`, `replyUncorrelated`, `unexpectedBankAnswer`, `tooManyExchanges` |
| Authentication | `approvalRequired`, `loginRejected`, `initializationRefused`, `loginReplyUnreadable` |
| Account and orders | `accountNotFound`, `accountNotSupported`, `ordersUnavailable`, `lookbackExceeded` |
| Statements and bookings | `statementAccountMismatch`, `statementSequenceBroken`, `statementUnbalanced`, `statementEndNotCovered`, `bookingInvalid`, `bookingOutsideWindow` |
| Pending entries with an invalid date, amount, currency or reference, or a missing part | `pendingInvalid` |
| Pending entries, incomplete (for example small amounts hidden) | `pendingIncomplete` |
| Securities depot answer invalid (format, date, number or currency) | `depotInvalid` |
| Securities depot answer incomplete (pages or total do not add up) | `depotIncomplete` |
| Booked balance | `balanceInvalid`, `balanceBeforeWindowEnd` |
| Sync and delivery | `readResultInvalid`, `readerThrew`, `committedBookingMissing`, `referenceReused`, `deliveryFailed`, `unexpectedError` |
| Import | `importInvalid`, `importConflict`, `importRejected` |
| State and recovery | `stateUnreadable`, `stateWriteFailed`, `sessionUnreadable`, `sessionFormatUnknown`, `interruptedRun`, `recoveryAcknowledgementRequired` |

## Architecture

The Bun backend reads account data through `lib-fints`. Its opt-in ING transport and offline simulator feed the same sync code, which reconciles overlapping reads and tracks the last complete checkpoint. Bookings, balances and sync state live in PostgreSQL, accessed through Drizzle ORM; the SQL migrations in `backend/drizzle` run on every start. Docker Compose runs the live check in one container and, optionally, PostgreSQL in another. A mobile-first Next.js frontend and a separate Python ML component are planned.

## License

[Unlicense](UNLICENSE) for planner code. The [local `lib-fints` patch](backend/patches/lib-fints@1.5.3.patch) modifies Robert Weber’s `lib-fints` 1.5.3 and retains its [LGPL-2.1-or-later license](backend/patches/COPYING.lib-fints). Bun applies the patch on install: it requires an injected transport, keeps wire data out of error output, and preserves exact booking amounts. Other third-party dependencies retain their own licenses.
