# Finance Tracker contributor guide

## Repository map

- `backend/src/banking/sync.ts` reconciles overlapping reads and commits each batch through the store interfaces in `backend/src/banking/account-store.ts`. `login-sync.ts` reads every configured account of one bank login in turn, `login-listing.ts` lists the accounts a login returns, and `depot-sync.ts` reads every configured securities depot of the login and saves each complete snapshot through `depot-store.ts`; all three use the login operations of the same store, scoped by `login-scope.ts`.
- `backend/src/storage/` implements that store in PostgreSQL: the Drizzle schema, the migration runner, `PostgresAccountStore` (locking, checkpoints, recovery), the user, session, settings and access stores, and `sync-locks.ts`, whose advisory locks the sync and user deletion share. The auth halt, the FinTS session and the login run journal belong to a bank login (`bank_logins`); the checkpoint belongs to each account. Each account's pending entries live in `pending_bookings`, written by `postgres-pending-rows.ts`; every complete read replaces them and the import leaves them untouched. `PostgresDepotStore` appends each complete depot read as a snapshot to `depots`, `depot_statements` and `depot_holdings` (rows in `postgres-depot-rows.ts`), each in its own transaction, apart from the bookings. `backend/drizzle/` holds the generated SQL migrations; every start applies them. Generate new ones with `bun run db:generate` and commit them.
- `backend/src/banking/fints/`: `ing-connection` shares one ING login across account reads, depot reads and the account listing, `ing-reader` is the single-account entry point, the other `ing-*` modules hold the dialogue checks, account and depot matching and statement parsing, `mt535-*` and `depot-statement` parse and check securities statements bank-neutrally, `checks` and `types` define shared validation and results, and `fake-ing-bank` provides the offline fixtures.
- `backend/src/http/` runs the API server started by `backend/scripts/serve.ts`: the route table, the request guards (origin, JSON content type, session, forced password change, admin) and the JSON responses. `backend/src/auth/` holds the setup, sign-in, registration, OIDC and user administration rules, `backend/src/access/` the per-item access check, `backend/src/read-api/` the read responses and `backend/src/crypto/sealed-text.ts` the encryption of the FinTS session and the OIDC client secret with the server key. Every route outside the public list pinned in `backend/tests/route-table.test.ts` needs a session, and an item the user cannot see answers the same 404 as a missing one.
- `backend/scripts/verify-fints.ts` runs the real reader against the simulated bank. `backend/tests/` holds the offline suite; `backend/patches/` holds the local `lib-fints` patch and its license.
- `backend/src/live-check/` and `backend/scripts/live-check.ts` implement the owner-run live check: a read of one closed period for every configured ING account, `accounts`, `depot` (the configured securities depots), `reset-auth`, `recover`, and the one-time `bookings.json` import. It is configured from the environment and runs as the `live-check` command inside the app container. New accounts and depots belong to the user who holds the bank login; `--owner` names that user for a login without a holder. CI never runs a live read.
- `Dockerfile` builds the app image: the API server is its entrypoint and `live-check` is a command on its `PATH`. `docker-compose.yml` runs it with `.env`, publishes the API on `127.0.0.1:8080` and adds an optional PostgreSQL service in the `bundled-db` profile; `.env.example` lists the settings. The `app` service runs read-only, without capabilities, with `no-new-privileges` and an init process; keep it that way.
- `.github/workflows/backend.yml` runs the backend checks against a PostgreSQL service. Its `docker` job builds the image and runs the synthetic verifier and a synthetic import in it against the bundled database, then starts the API server, runs first-run setup and reads the imported account. Its `podman` job runs the same image under rootless Podman, imports into a freshly started database and checks the API server the same way, so the app's own database wait stays covered without Compose healthchecks. The workflow guard allows only the offline `import` form of the live check in CI. `flake.nix` defines the development shell and the README/license package.

## Implementation rules

- Run backend TypeScript on Bun. Keep bank access inside the FinTS connector and overlap reconciliation outside it. The backend owns database access through Drizzle ORM on PostgreSQL.
- Keep amounts in exact `bigint` minor units, and depot quantities and prices as canonical decimal strings stored as `numeric`; never use floats. Keep pending and booked entries distinct. Match bookings by booking date, value date, amount and currency; description and bank reference can change.
- Keep FinTS handling bank-neutral and spec-conformant. Put unavoidable bank-specific behaviour only in that bank's selectable profile, never in shared reader or sync code.
- Return discriminated unions from readers and sync rather than throwing for failures. Use a fixed, non-sensitive `reason` code for failures, not exception or bank text.
- Never advance the checkpoint on a partial read. Commit the bookings, the booked balance, the pending entries and the checkpoint in one transaction; if that commit fails, return `deliveryFailed` without changing anything.
- Keep tests and the verifier offline. Test incomplete reads and approval challenges separately from a confirmed empty period. Halt authentication on any FinTS `9xxx` answer during login. Require separate authorization for a live read. Never request credentials in chat or expose credentials, raw FinTS messages, private transactions or training data in logs, Git, Nix inputs or external models.
- Validate unattended sync before building the frontend, ML or an importer for bank export files. A synthetic pass is not live validation.
- Use Biome for TypeScript formatting and lint. Do not add comments to code, config or tests.
- Keep the planned mobile-first frontend on Next.js App Router with React, TypeScript, Tailwind CSS and shadcn/ui. Verify the `Next.js > 16` requirement before pinning a release. Use the application API; keep credentials and private financial data out of client bundles, static output and shared caches. Keep Python separate for ML, not banking.

## Environment and verification

Enter the project shell with `nix develop` or approve `.envrc` with `direnv allow`. In that shell, plain `nix build` at the flake root silently refreshes an ordinary, writable `result/` directory on success. Other Nix invocations pass through. Keep `flake.lock` in Git; `nix flake check --no-build --no-allow-import-from-derivation` checks the flake, not ING compatibility.

From `backend/`, run `bun install --no-env-file --frozen-lockfile`, `bun run --no-env-file typecheck`, `bun run --no-env-file lint`, `bun test --no-env-file` and `bun run --no-env-file verify:fints --mode=synthetic </dev/null`. Tests and the verifier need PostgreSQL. In the dev shell they start a throwaway cluster in `TMPDIR`; keep it on a private local filesystem. Otherwise set `FINANCE_TRACKER_TEST_DATABASE_URL` for the tests and `DATABASE_URL` for the verifier to an administrative URL whose role has `CREATEDB`, because they create and drop `ft_test_*` databases there. The Docker image is built only in CI.

## Working in this repository

- Read `.hermes/IDEA.md` if present, otherwise `IDEA.md` or `idea.md`. Follow the component choices above if older notes leave them open.
- Keep agent-only notes, evidence and handoffs under the ignored `.hermes/` directory. Verify they stay untracked and excluded from packages. Preserve `.hermes/IDEA.md` and unconsumed handoffs.
- Work on a task branch, not `main`. Keep follow-up fixes on that branch while its PR is open. Preserve unrelated changes and review the exact diff before delivery. Do not merge or rewrite history without explicit authorization.
- Keep `README.md` user-facing and current. Preserve `UNLICENSE` and third-party notices.
- Temporary development workarounds, such as the command-line live check, are listed in issue #43. Add each new one there when you introduce it, and remove them only as that issue describes.

## Issue-driven development

- Track all work in GitHub issues. Create a new issue before starting a new feature or a large-scale problem. Do not open issues for small problems; fix them in the current work and list them in its issue's task list.
- Handle follow-up problems that arise from an open pull request's work in that same pull request, not in a new one. Add them to the task list of the issue the pull request closes instead of opening a separate issue.
- Assign every issue to a milestone. If no existing milestone fits, ask the owner which one to use or whether to create a new one.
- Scope each issue to one process or feature. List its smaller steps or related findings as a task list in the issue body rather than as separate issues.
- Use sub-issues only for a large piece of work that splits into substantial parts, such as the pages of a new frontend.
- Reference the issue in the branch's pull request so that merging it closes the issue.
- Keep issues free of private data: no credentials, IBANs, amounts, booking text or raw FinTS messages.
