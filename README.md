# Finance Tracker

## Summary

A personal financial planner for ING Deutschland accounts. The first backend module reads a simulated bank’s balances and bookings over FinTS. There is no live bank connection or dashboard yet.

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

For callers that keep state between runs, `LocalStateStore` uses one owner-only directory per account. After an interrupted run, the owner can call `store.recoverInterruptedRun(accountKey, { acknowledgeUnknownOutcome: true })`. A `busy` result means another process still owns the directory; `recovered` restores the previous checkpoint and leaves authentication halted. Call `store.resetAuth(accountKey)` separately only when a fresh login is appropriate. Neither operation contacts the bank. Do not delete the lock file or the checkpoint to force a retry.

## Architecture

The mobile-first Next.js frontend will use Tailwind CSS and shadcn/ui and call the TypeScript backend. The backend will read from ING through `lib-fints` and store financial data in PostgreSQL using Drizzle ORM. Python is reserved for a separate ML component later.

## License

[Unlicense](UNLICENSE) for planner code. The [local `lib-fints` patch](backend/patches/lib-fints@1.5.3.patch) modifies Robert Weber’s `lib-fints` 1.5.3 and retains its [LGPL-2.1-or-later license](backend/patches/COPYING.lib-fints). Bun applies the patch on install: it requires an injected transport, keeps wire data out of error output, and preserves exact booking amounts. Other third-party dependencies retain their own licenses.
