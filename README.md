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

Run `bun run --no-env-file verify:fints --mode=synthetic` from `backend/` on Linux with glibc. The verifier starts with two identical purchases, then reads the same period after a one-cent refund. It should add two bookings, then one, then none on replay. All displayed rows and balances are invented. It also checks that an interrupted or incomplete read leaves the saved checkpoint unchanged. A passing run does not establish that ING will return the same data or allow unattended access.

The verifier creates and removes its own state in the local temporary directory. If `TMPDIR` points into a shared checkout, select a private local temporary directory instead. The default Nix package contains only this README and the license.

The verifier never contacts ING. For a separately authorized owner-local integration, compose `createIngReader(profile, createIngTransport())` with `syncAccount`. The profile takes a local account key, one ING Girokonto IBAN, the application's registered FinTS product ID, and the online-banking username and password. Provide login inputs from your own local secret storage, not from command-line arguments, Git, or a shared `.env` file. Use a separate, private state directory for the real account.

The reader requests closed booking dates within the period the bank advertises. It accepts MT940 and CAMT.052.001.08 statements that identify the requested account, reconcile their booked balances, and cover the requested end date. A later balance does not prove that missing statement days were empty. If approval is required, the reader stops without submitting or polling for a TAN. [ING's FinTS help](https://www.ing.de/hilfe/log-in/fints/) distinguishes the Girokonto's 90-day transaction lookback from the separate requirement to log in to online banking every 90 days. A successful read alone does not prove unattended sync: compare an initial read locally, then repeat from a fresh process after a new booking appears.

For callers that keep state between runs, `LocalStateStore` uses one owner-only directory per account. After an interrupted run, the owner can call `store.recoverInterruptedRun(accountKey, { acknowledgeUnknownOutcome: true })`. A `busy` result means another process still owns the directory; `recovered` restores the previous checkpoint and leaves authentication halted. Call `store.resetAuth(accountKey)` separately only when a fresh login is appropriate. Neither operation contacts the bank. Do not delete the lock file or the checkpoint to force a retry.

## Architecture

The Bun backend reads account data through `lib-fints`. Its opt-in ING transport and offline simulator feed the same sync code, which reconciles overlapping reads and tracks the last complete checkpoint. A mobile-first Next.js frontend, PostgreSQL storage through Drizzle ORM, and a separate Python ML component are planned.

## License

[Unlicense](UNLICENSE) for planner code. The [local `lib-fints` patch](backend/patches/lib-fints@1.5.3.patch) modifies Robert Weber’s `lib-fints` 1.5.3 and retains its [LGPL-2.1-or-later license](backend/patches/COPYING.lib-fints). Bun applies the patch on install: it requires an injected transport, keeps wire data out of error output, and preserves exact booking amounts. Other third-party dependencies retain their own licenses.
