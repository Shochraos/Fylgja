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
bun install --frozen-lockfile
```

## Usage

Run `bun run verify:fints --mode=synthetic` from `backend/`. It prints invented bookings, a booked balance, and the results of overlapping reads and failure cases. It uses temporary state rather than your account or credentials. A passing run verifies the connector against the fixtures, not against ING. The default Nix package still contains only this README and the license.

## Architecture

The mobile-first Next.js frontend will use Tailwind CSS and shadcn/ui and call the TypeScript backend. The backend will read from ING through `lib-fints` and store financial data in PostgreSQL using Drizzle ORM. Python is reserved for a separate ML component later.

## License

[Unlicense](UNLICENSE) for planner code. The [local `lib-fints` patch](backend/patches/lib-fints@1.5.3.patch) modifies Robert Weber’s `lib-fints` 1.5.3 and retains its [LGPL-2.1-or-later license](backend/patches/COPYING.lib-fints). Bun applies the patch on install: it requires an injected transport, keeps wire data out of error output, and preserves exact booking amounts. Other third-party dependencies retain their own licenses.
