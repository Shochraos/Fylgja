# Finance Tracker

## Summary

A personal financial planner for ING Deutschland accounts. The backend has a read-only FinTS adapter for ING and a separate simulated bank for offline verification. The ING adapter has not been tested against a live account. There is no dashboard yet.

## Installation

With Nix flakes enabled, enter the development environment from the repository root:

```sh
nix develop
```

Install the backend dependencies in that shell:

```sh
cd backend
bun install --no-env-file --frozen-lockfile
```

## Usage

Run `bun run --no-env-file verify:fints --mode=synthetic` from `backend/` on Linux with glibc. The verifier exercises the ING reader against a simulated ING bank. It starts with two identical purchases, then reads the same period after a one-cent refund. It should add two bookings, then one, then none on replay, and its in-memory store should end up with three bookings. All displayed rows and balances are invented. It also checks that an interrupted or incomplete read, or a failed hand-off to storage, leaves the saved checkpoint unchanged. A passing run does not establish that ING will return the same data or allow unattended access.

The verifier creates and removes its own state in the local temporary directory. If `TMPDIR` points into a shared checkout, select a private local temporary directory instead. The default Nix package contains only this README and the license.

The verifier never contacts ING. For a separately authorized owner-local integration, compose `createIngReader(profile, createIngTransport())` with `syncAccount`. The profile takes a local account key, one ING Girokonto IBAN, the application's registered FinTS product ID, and the online-banking username and password. Provide login inputs from your own local secret storage, not from command-line arguments, Git, or a shared `.env` file. Use a separate, private state directory for the real account.

`syncAccount` takes a `deliver` function as its last argument. After a complete read it calls `deliver` with every booking in the window, the new bookings and the booked balance, and saves the checkpoint only after `deliver` returns. Return or resolve only once the bookings are durably stored, and store them as an insert-or-update by `id`.

Sync matches bookings by booking date, value date, amount and currency. Changes to descriptions or bank references do not stall sync: the current text is delivered under the matched ID. Bookings with the same key get distinct IDs. Sync first matches unchanged text, then assigns remaining IDs in read order. IDs can swap between same-day, same-amount bookings with the same value date and currency when their text changes. A booking that disappears and is replaced by a different booking with the same key can look like a text edit. IDs also depend on the account key, so give each account a stable key that no other account writing to the same storage uses.

If the reader throws, the result is `failed`. Nothing is delivered, the checkpoint is unchanged, and the interrupted-run marker is removed, so you can retry without recovery. If `deliver` throws, the result is `deliveryFailed` and the checkpoint stays where it was. Retry the same window. Once a checkpoint exists, a window that starts after it returns `incomplete`, so a later run cannot skip the failed dates; before the first successful sync, nothing enforces this. If saving the checkpoint fails after a successful delivery, the result is `failed` and the interrupted-run marker stays: recover as described below, reset authentication, and retry the same window. After a delivery or checkpoint failure, the retry delivers the same new bookings with the same IDs when the bank returns the same bookings in the same order. Delivery can repeat, so bookings are not lost as long as you retry within the bank's lookback period.

The reader requests closed booking dates within the period the bank advertises. It accepts MT940 and CAMT.052.001.08 statements that identify the requested account, reconcile their booked balances, and cover the requested end date. A later balance does not prove that missing statement days were empty. If approval is required, the reader stops without submitting or polling for a TAN. [ING's FinTS help](https://www.ing.de/hilfe/log-in/fints/) distinguishes the Girokonto's 90-day transaction lookback from the separate requirement to log in to online banking every 90 days. A successful read alone does not prove unattended sync: compare an initial read locally, then repeat from a fresh process after a new booking appears.

For callers that keep state between runs, `LocalStateStore` uses one owner-only directory per account. `busy` means another process holds the directory lock. If the lock is free but `interrupted-run.json` remains, `syncAccount` and `store.resetAuth(accountKey)` return `recoveryRequired`. The owner can call `store.recoverInterruptedRun(accountKey, { acknowledgeUnknownOutcome: true })`; `recovered` means the previous checkpoint was restored and authentication is halted. Call `store.resetAuth(accountKey)` separately only when a fresh login is appropriate. Neither recovery nor reset contacts the bank. Do not delete the marker or the checkpoint to force a retry.

Version 1 state files are refused and must be recreated in a fresh state directory. IDs from version 1 are not compatible; reconcile any previously delivered bookings before importing into the same storage.

### Sync diagnostics

The `reason` field is a fixed diagnostic code and is safe to log alongside `kind`. Do not log complete results, which contain banking data. `busy` has no reason; `authHalted` has a reason only when this run caused the halt, not when it was already set in saved state.

| Area | Reasons |
| --- | --- |
| Inputs and checkpoint | `invalidProfile`, `invalidWindow`, `invalidSession`, `windowSkipsCheckpoint`, `accountKeyMismatch` |
| Transport and FinTS dialogue | `transportFailed`, `replyMalformed`, `replyUncorrelated`, `unexpectedBankAnswer`, `tooManyExchanges` |
| Authentication | `approvalRequired`, `loginRejected`, `initializationRefused` |
| Account and orders | `accountNotFound`, `accountNotCheckingEur`, `ordersUnavailable`, `lookbackExceeded` |
| Statements and bookings | `statementAccountMismatch`, `statementSequenceBroken`, `statementUnbalanced`, `statementEndNotCovered`, `bookingInvalid`, `bookingOutsideWindow` |
| Booked balance | `balanceInvalid`, `balanceBeforeWindowEnd` |
| Sync and delivery | `readResultInvalid`, `readerThrew`, `committedBookingMissing`, `referenceReused`, `deliveryFailed`, `unexpectedError` |
| State and recovery | `platformUnsupported`, `statePathUnsafe`, `stateUnreadable`, `stateVersionUnsupported`, `stateWriteFailed`, `interruptedRun`, `recoveryAcknowledgementRequired` |

## Architecture

The Bun backend reads account data through `lib-fints`. Its opt-in ING transport and offline simulator feed the same sync code, which reconciles overlapping reads and tracks the last complete checkpoint. A mobile-first Next.js frontend, PostgreSQL storage through Drizzle ORM, and a separate Python ML component are planned.

## License

[Unlicense](UNLICENSE) for planner code. The [local `lib-fints` patch](backend/patches/lib-fints@1.5.3.patch) modifies Robert Weber’s `lib-fints` 1.5.3 and retains its [LGPL-2.1-or-later license](backend/patches/COPYING.lib-fints). Bun applies the patch on install: it requires an injected transport, keeps wire data out of error output, and preserves exact booking amounts. Other third-party dependencies retain their own licenses.
