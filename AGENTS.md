# Finance Tracker contributor guide

## Repository map

- `backend/src/banking/sync.ts` reconciles overlapping reads and delivers batches. `backend/src/banking/state-store.ts` owns locking, checkpoints and recovery.
- `backend/src/banking/fints/`: `ing-reader` handles the ING dialogue, `ing-statements` parses statements, `ing-transport` handles requests, `checks` and `types` define shared validation and results, and `fake-ing-bank` provides the offline fixtures.
- `backend/scripts/verify-fints.ts` runs the real reader against the simulated bank. `backend/tests/` holds the offline suite; `backend/patches/` holds the local `lib-fints` patch and its license.
- `backend/src/live-check/` and `backend/scripts/live-check.ts` implement `bun run live-check`, the owner-run read of one closed ING period. CI never runs it.
- `.github/workflows/backend.yml` runs the backend checks. `flake.nix` defines the development shell and the README/license package.

## Implementation rules

- Run backend TypeScript on Bun. Keep bank access inside the FinTS connector and overlap reconciliation outside it. The backend owns database access; the planned stack is PostgreSQL with Drizzle ORM.
- Keep amounts in exact `bigint` minor units. Keep pending and booked entries distinct. Match bookings by booking date, value date, amount and currency; description and bank reference can change.
- Keep FinTS handling bank-neutral and spec-conformant. Put unavoidable bank-specific behaviour only in that bank's selectable profile, never in shared reader or sync code.
- Return discriminated unions from readers and sync rather than throwing for failures. Use a fixed, non-sensitive `reason` code for failures, not exception or bank text.
- Never advance the checkpoint on a partial read. Call `deliver` before saving it; if delivery throws, return `deliveryFailed` without advancing the checkpoint.
- Keep tests and the verifier offline. Test incomplete reads and approval challenges separately from a confirmed empty period. Halt authentication on any FinTS `9xxx` answer during login. Require separate authorization for a live read. Never request credentials in chat or expose credentials, raw FinTS messages, private transactions or training data in logs, Git, Nix inputs or external models.
- Validate unattended sync before building the frontend, ML or a file importer. A synthetic pass is not live validation.
- Use Biome for TypeScript formatting and lint. Do not add comments to code, config or tests.
- Keep the planned mobile-first frontend on Next.js App Router with React, TypeScript, Tailwind CSS and shadcn/ui. Verify the `Next.js > 16` requirement before pinning a release. Use the application API; keep credentials and private financial data out of client bundles, static output and shared caches. Keep Python separate for ML, not banking.

## Environment and verification

Enter the project shell with `nix develop` or approve `.envrc` with `direnv allow`. In that shell, plain `nix build` at the flake root silently refreshes an ordinary, writable `result/` directory on success. Other Nix invocations pass through. Keep `flake.lock` in Git; `nix flake check --no-build --no-allow-import-from-derivation` checks the flake, not ING compatibility.

From `backend/`, run `bun install --no-env-file --frozen-lockfile`, `bun run --no-env-file typecheck`, `bun run --no-env-file lint`, `bun test --no-env-file` and `bun run --no-env-file verify:fints --mode=synthetic </dev/null`. Use a private local filesystem for test state; the state store requires Linux with glibc.

## Working in this repository

- Read `.hermes/IDEA.md` if present, otherwise `IDEA.md` or `idea.md`. Follow the component choices above if older notes leave them open.
- Keep agent-only notes, evidence and handoffs under the ignored `.hermes/` directory. Verify they stay untracked and excluded from packages. Preserve `.hermes/IDEA.md` and unconsumed handoffs.
- Work on a task branch, not `main`. Keep follow-up fixes on that branch while its PR is open. Preserve unrelated changes and review the exact diff before delivery. Do not merge or rewrite history without explicit authorization.
- Keep `README.md` user-facing and current. Preserve `UNLICENSE` and third-party notices.
