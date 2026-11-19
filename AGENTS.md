# Finance Tracker contributor guide

Finance Tracker is a planned personal financial planner for ING Deutschland. The repository contains a Nix bootstrap and planning notes, not a runnable application. Stack choices below are settled; they do not authorize scaffolding or live bank access.

## Component boundaries

- `frontend/`: mobile-first React and TypeScript with Next.js App Router, Tailwind CSS and shadcn/ui. Verify the `Next.js > 16` requirement before pinning a release. The frontend calls the application API; keep banking credentials, database access and private financial data out of client bundles, static output and shared caches.
- `backend/`: TypeScript owns the application API, financial logic, read-only FinTS imports through `lib-fints`, and PostgreSQL access through Drizzle ORM. The web framework, runtime, API contract and schema are not settled.
- Python is reserved for a separate ML component called by the backend. It is not a banking bridge. No ML task, framework or transport has been selected.

## First milestone: unattended FinTS sync

Validate the connector before building screens, ML or a file importer. With the planner's own registered FinTS product ID and separate authorization for a live read, the owner authenticates locally. A later run in a fresh process must pick up a new booked transaction without interaction and without duplicating older bookings in an overlapping period. A successful login or mock is not proof. ING still requires periodic online-banking login. Backfill the current year later.

Use synthetic accounts and statements for development and CI. Test incomplete pages and authentication challenges separately from an empty result; never mark a partial sync complete. Keep amounts exact and distinguish booked from pending entries. Never request credentials in chat or put credentials, raw FinTS messages, private transactions or training data in logs, Git, Nix inputs or external models.

## Environment and verification

The root `flake.nix` declares Node.js, Bun, Python and uv. Use `nix develop` for the shell and `nix flake check --no-build --no-allow-import-from-derivation` for evaluation. Neither command verifies ING sync. There are no application startup, migration or test commands yet. Add behavioral tests with the code they cover; agree on a test framework before introducing one.

Run authorized builds as `agent` via `ssh nix-workspace`, after checking the hostname, in `/projects/finance-tracker` using the project environment. Keep `flake.lock` in Git. The bootstrap package ships only `README.md` and `UNLICENSE`. The required dev-shell wrapper for `nix build` is not implemented: it must use `--no-link`, refresh an ordinary `result/` directory even on cache hits, and be silent on success while preserving errors.

## Working in this repository

- Read `.hermes/IDEA.md` if present, otherwise the legacy root idea note (`IDEA.md` or `idea.md`). If older notes leave the ORM or banking client open, use the component choices above.
- Keep agent-only notes, evidence and one handoff per receiving session under the ignored `.hermes/` directory. Verify private files are untracked and excluded from packages. Preserve `.hermes/IDEA.md` and other sessions' unconsumed handoffs.
- Use a fresh task branch, not `main`. Keep follow-up fixes on that branch while its PR is open. Preserve unrelated changes and review the exact diff before delivery. Do not merge or rewrite history without explicit authorization.
- Keep `README.md` user-facing. Update it for major architecture changes or when requested. Preserve the root `UNLICENSE` and third-party notices.
