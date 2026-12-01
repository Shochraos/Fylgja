# Finance Tracker

## Summary

A personal financial planner for ING Deutschland accounts. The backend has a read-only ING FinTS adapter. Its offline verifier runs the same reader against a simulated ING bank. Live account access is unverified, and there is no dashboard yet.

## Installation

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

## Usage

Run `bun run --no-env-file verify:fints --mode=synthetic` from `backend/` on Linux with glibc. The verifier starts with two identical purchases, then reads the same period after a one-cent refund. It should add two bookings, then one, then none on replay. Its in-memory store ends up with three bookings. All displayed rows and balances are invented. An interrupted or incomplete read or a failed delivery must leave the saved checkpoint unchanged. A passing run does not establish that ING will return the same data or allow unattended access.

The verifier creates and removes its own state in the local temporary directory. If `TMPDIR` points into a shared checkout, choose a private local temporary directory instead.

The verifier never contacts ING. For a separately authorized owner-local integration, compose `createIngReader(profile, createIngTransport())` with `syncAccount`. The profile takes a local account key, one ING Girokonto IBAN, the application's registered FinTS product ID, and the online-banking username and password. Provide login inputs from your own local secret storage, not from command-line arguments, Git, or a shared `.env` file. Use a separate, private state directory for the real account.

`syncAccount` takes a `deliver` function as its last argument. After a complete read it calls `deliver` with every booking in the window, the new bookings and the booked balance, and saves the checkpoint only after `deliver` returns. Return or resolve only once the bookings are durably stored, and store them as an insert-or-update by `id`.

Sync matches bookings by booking date, value date, amount and currency. It delivers updated descriptions or bank references under the matched ID. Bookings with the same key get distinct IDs. Sync matches unchanged text first, then assigns the remaining IDs in read order. If two same-key bookings both change text, their IDs can swap. If a different booking replaces one with the same key, sync can treat that as a text edit. IDs also depend on the account key: use a stable key that no other account writing to the same storage uses.

If the reader throws, sync delivers nothing and leaves the checkpoint unchanged. It removes the interrupted-run marker if cleanup succeeds and returns `failed` with `readerThrew`. A cleanup failure can instead return `stateWriteFailed`. If a later sync returns `recoveryRequired`, follow the recovery steps below.

If `deliver` throws, sync returns `deliveryFailed` and leaves the checkpoint unchanged. Retry the same window. Once a checkpoint exists, a window that starts after it returns `incomplete` with `windowSkipsCheckpoint`. Before the first successful sync, nothing enforces this. If saving the checkpoint fails after a successful delivery, sync returns `failed` and leaves the marker. Recover as described below, reset authentication and retry the same window. After a delivery or checkpoint failure, retrying with the same bookings in the same order delivers the same new bookings with the same IDs. Delivery can repeat; retry before the dates fall outside the bank's lookback period.

The reader requests closed booking dates within the period the bank advertises. It accepts MT940 and CAMT.052.001.08 statements that identify the requested account, reconcile their booked balances and cover the requested end date. A later balance does not prove that missing statement days were empty. If approval is required, the reader stops without submitting or polling for a TAN. A `9xxx` reply during login halts authentication. An unreadable login reply also halts authentication. Sync won't try again until you [reset authentication](#interrupted-runs-and-upgrades). [ING's FinTS help](https://www.ing.de/hilfe/log-in/fints/) distinguishes the Girokonto's 90-day transaction lookback from the separate requirement to log in to online banking every 90 days. A successful read alone does not prove unattended sync: compare an initial read locally, then repeat from a fresh process after a new booking appears.

### Live check on your own machine

`bun run live-check` reads one closed period from your own ING account and saves the bookings to a private file. Run it by hand in a terminal on your own machine. `read` asks for your ING username and PIN at hidden prompts. It refuses to read from pipes, files or CI, or whenever the `CI` variable is set. `reset-auth` and `recover` never prompt or contact ING. CI never runs the command.

Pick one data directory outside this checkout and pass the same `--dir` to `read`, `reset-auth` and `recover`. Without `--dir`, all three use `$XDG_STATE_HOME/finance-tracker/ing-live`, or `~/.local/state/finance-tracker/ing-live` if `XDG_STATE_HOME` is not an absolute path. The examples below set `DIR` once. Create the directory and an empty, private `config.json` without overwriting an existing one:

```sh
DIR=~/.local/state/finance-tracker/ing-live
mkdir -p -m 700 "$DIR"
test -e "$DIR/config.json" || install -m 600 /dev/null "$DIR/config.json"
```

Then open `"$DIR/config.json"` in a text editor and enter your own values, so they never become shell commands or land in your shell history. It must hold only these three keys and must keep mode 600. The values below are placeholders, and the command refuses them:

```json
{ "accountKey": "my-giro", "iban": "DE00500105170000000000", "productId": "YOUR-PRODUCT-ID" }
```

`accountKey` is a stable local name, `iban` is your Girokonto IBAN and `productId` is the application's registered FinTS product ID. The command checks the IBAN, including the ING bank code and checksum, before it asks for anything.

From `backend/`, run the first-run safety step with a closed window within the last 90 days, replacing both dates with real ones (`--from` on or before `--to`, both before today). Wait for the `ING username:` prompt and type a dummy username such as `test`. At the `ING PIN:` prompt type a few dummy characters and press Ctrl-C. Do not enter your real PIN until both of these happened: the command printed `Cancelled. Nothing was sent to ING.`, and nothing you typed appeared on screen.

```sh
bun run live-check read --from=YYYY-MM-DD --to=YYYY-MM-DD --dir="$DIR"
```

Then run the same command again and enter both real values. It saves the bookings and the booked balance to `bookings.json` in the data directory, then prints the number of bookings and how many were new. It never prints your login, IBAN, amounts or booking text. Compare the saved bookings and the booked balance with online banking.

To check an overlapping read, wait for a new booking and for its booking day to close. Then read a window that overlaps the previous one and ends on or after that day. It should report 1 new. Run the same window again. It should report 0 new.

Leave `bookings.json` in place between reads. If you moved or replaced it, restore it before the next read, or start with a new data directory. The command catches this only partly: an overlapping read reports `deliveryFailed`, and keeps the checkpoint, when the file lacks bookings that earlier reads saved for the same dates. It cannot notice missing bookings from dates outside the new window.

If ING asks for approval, the command stops without submitting anything. If the login is refused, it halts authentication. Check your login in online banking, then run `bun run live-check reset-auth --dir="$DIR"`. If a run was interrupted, run `bun run live-check recover --dir="$DIR"`, then `reset-auth` with the same `--dir` before the next read. Neither command contacts ING.

If a read fails and the reason does not explain why, do not retry right away. A login refusal that the command cannot match to its request can end as `failed (replyUncorrelated)` without halting authentication, so the next run logs in again. First confirm in online banking that your account is not locked and that your username and PIN are correct. Then run the same `read` command once more with `--diagnose` added. This is a real login attempt. After the usual result it prints one line per exchange with ING and, if a reply-correlation check failed, the name of that check. When the command checks the selected account, it also prints an `account` line: the account type as a category (for example `CheckingAccount`, or `absent` if ING does not state one), whether the IBAN, currency, bank and account number matched, and whether ING lists the balance and statement orders for the account. If the result is `unexpectedError`, the trace ends with a `failed stage:` line, followed by an `mt940` line when ING's statement layout was not accepted. The `failed stage:` line names the last step the read had started (`synchronization`, `discovery`, `statement` or `balance`) and a fixed label for where the error came from, for example `mt940Frame` when ING's statement layout was not accepted, `library` for the banking library or `reader` for this program. After `mt940Frame` it prints one more line starting with `mt940`: the statement and line number in ING's statement data where the layout check stopped, the total line count, the rule that failed, the kind of that line and of the line before it (a field tag such as `:86:`, or `blank`, `dash`, `dashText`, `colonText`, `text` or `none`) and the kind of line endings. If a text line itself starts like a field tag, that prefix of up to 5 characters can appear, but never values, amounts or other text; a value it cannot confirm is shown as `unknown`. Apart from the check names, the `account` line, the `failed stage:` line and the `mt940` line, which use only fixed labels, tag-like prefixes and line counts, the trace shows only the message structure and numeric ING codes. It never shows your login, IBAN, account number, amounts, booking text, ING's answer texts or error messages. Use it for one run, not routinely.

### Interrupted runs and upgrades

Use a separate owner-only `LocalStateStore` directory for each account. `busy` means another process holds the directory lock. If the lock is free but `interrupted-run.json` remains, `syncAccount` and `store.resetAuth(accountKey)` return `recoveryRequired` with `interruptedRun`. Call `store.recoverInterruptedRun(accountKey, { acknowledgeUnknownOutcome: true })` to recover. `recovered` means the previous checkpoint was restored and authentication is halted. Call `store.resetAuth(accountKey)` separately only when a fresh login is appropriate. Neither recovery nor reset contacts the bank. Do not delete the marker or checkpoint to force a retry.

The state format is now version 2. The store refuses version 1 state files. If an older build left a version 1 `interrupted-run.json`, sync still returns `recoveryRequired`, but recovery refuses the old marker with `stateVersionUnsupported`. After upgrading, start with a fresh, private state directory. Version 1 booking IDs are not compatible; reconcile any previously delivered bookings before importing into the same storage.

### Sync diagnostics

Every non-complete reader result and every sync failure carries a fixed `reason` code. `busy` has no reason, and `authHalted` has one only if the current run caused the halt. Log `kind` and `reason` rather than entire results, which may contain banking data.

| Area | Reasons |
| --- | --- |
| Inputs and checkpoint | `invalidProfile`, `invalidWindow`, `invalidSession`, `windowSkipsCheckpoint`, `accountKeyMismatch` |
| Transport and FinTS dialogue | `transportFailed`, `replyMalformed`, `replyUncorrelated`, `unexpectedBankAnswer`, `tooManyExchanges` |
| Authentication | `approvalRequired`, `loginRejected`, `initializationRefused`, `loginReplyUnreadable` |
| Account and orders | `accountNotFound`, `accountNotCheckingEur`, `ordersUnavailable`, `lookbackExceeded` |
| Statements and bookings | `statementAccountMismatch`, `statementSequenceBroken`, `statementUnbalanced`, `statementEndNotCovered`, `bookingInvalid`, `bookingOutsideWindow` |
| Booked balance | `balanceInvalid`, `balanceBeforeWindowEnd` |
| Sync and delivery | `readResultInvalid`, `readerThrew`, `committedBookingMissing`, `referenceReused`, `deliveryFailed`, `unexpectedError` |
| State and recovery | `platformUnsupported`, `statePathUnsafe`, `stateUnreadable`, `stateVersionUnsupported`, `stateWriteFailed`, `interruptedRun`, `recoveryAcknowledgementRequired` |

## Architecture

The Bun backend reads account data through `lib-fints`. Its opt-in ING transport and offline simulator feed the same sync code, which reconciles overlapping reads and tracks the last complete checkpoint. A mobile-first Next.js frontend, PostgreSQL storage through Drizzle ORM, and a separate Python ML component are planned.

## License

[Unlicense](UNLICENSE) for planner code. The [local `lib-fints` patch](backend/patches/lib-fints@1.5.3.patch) modifies Robert Weber’s `lib-fints` 1.5.3 and retains its [LGPL-2.1-or-later license](backend/patches/COPYING.lib-fints). Bun applies the patch on install: it requires an injected transport, keeps wire data out of error output, and preserves exact booking amounts. Other third-party dependencies retain their own licenses.
