# Fylgja contributor guide

## Project overview

Fylgja reads bank accounts and securities depots over FinTS, keeps them in PostgreSQL and serves a Hono API and a TanStack Start web app from one container. [docs/architecture.md](docs/architecture.md) describes each module, store, lock and workflow; read the section for the area you change first.

- `backend/src/banking/` holds the bank-neutral sync and bank login rules; `banking/fints/` holds the FinTS connector, the ING profile and the offline fake bank.
- `backend/src/storage/` holds the PostgreSQL stores, the Drizzle schema and the sync locks; `backend/drizzle/` holds the generated migrations.
- `backend/src/sync-jobs/` runs bank login jobs, the scheduled sync, the sorting of bookings and the model's cash forecasts inside the API server; `backend/src/ml/` starts the Python part.
- `ml/` is the Python part, a separate uv package with two models, for categories and for daily balances. The API server starts one run at a time, of either.
- `backend/src/http/` is the Hono API server; `auth/`, `access/`, `read-api/` and `crypto/` under `backend/src/` serve it.
- `backend/src/config/` reads and writes `config.yaml`, the settings an admin changes.
- `net-worth/`, `manual-accounts/`, `categories/`, `preferences/`, `dates/`, `decimals/`, `profile/` and `exports/` under `backend/src/` hold rules without I/O.
- `backend/scripts/` holds the server entry, the synthetic verifier, the checks of automatic categories and of the cash forecast on real data, and the OpenAPI generator; `backend/tests/` holds the offline suite.
- `frontend/` is the web app, a separate Bun package that calls the API through the typed `hc<AppType>` client.
- `docs/` holds the guides that `README.md` links to: `deployment.md` (`.env`, Compose, published images and their tags, own PostgreSQL, host port, reverse proxy, backups, checks of automatic categories and the cash forecast, session passphrase), `configuration.md` (`config.yaml`), `api.md` (conventions, users and sign-in, routes, sharing, automatic categories, cash forecast, reasons, headers, typed client), `banking-and-sync.md` (bank logins, runs, scheduled sync, sync rules, reason codes), `development.md` (dev shell, tests, Python checks, frontend, screenshots, verifier, OpenAPI file), `frontend.md` (design rules of the web app) and `architecture.md` (modules, stores and locks, the image and CI). `docs/screenshots/` holds a picture of every page.
- `ICONS.md` holds the rules of the brand mark; `docs/logo/` holds the README pictures and the social preview.
- `Dockerfile`, `docker-compose.yml`, `.github/workflows/` and `flake.nix` hold the image, the Compose setup, CI with image publishing, and the development shell.

## Implementation rules

- Run backend TypeScript on Bun. Keep bank access inside the FinTS connector and overlap reconciliation outside it. The backend owns database access through Drizzle ORM on PostgreSQL.
- Serve the HTTP API with Hono and follow its best practices: write handlers directly after their path, split areas into sub-apps mounted with `app.route()`, chain routes and export `AppType` for the typed `hc` client, validate inputs with zod through hono-openapi's `validator` and describe every route with `describeRoute` so the OpenAPI file stays complete, and pass request state through typed `c.var`. Keep the fixed reason codes, the guard order and database-backed sessions; do not add Hono's `csrf`, `logger`, `cors` or session middleware.
- Every route outside the public list in `backend/tests/fixtures/api-routes.ts` needs a session, and an item the user cannot see answers the same 404 as a missing one.
- Keep amounts in exact `bigint` minor units, and depot quantities and prices as canonical decimal strings stored as `numeric`; never use floats; multiply decimal strings only through `decimals/scaled-decimal.ts` and `net-worth/decimal-product.ts`, and round once at the end. Keep pending and booked entries distinct. Match bookings by booking date, value date, amount and currency; description and bank reference can change.
- Keep FinTS handling bank-neutral and spec-conformant. Put unavoidable bank-specific behaviour only in that bank's selectable profile, never in shared reader or sync code.
- Return discriminated unions from readers and sync rather than throwing for failures. Use a fixed, non-sensitive `reason` code for failures, not exception or bank text.
- Never advance the checkpoint on a partial read. Commit the bookings, the booked balance, the statement closing balance, the pending entries and the checkpoint in one transaction; if that commit fails, return `deliveryFailed` without changing anything. A complete read whose closing balance is not on the window end, or not in the booked balance's currency, is incomplete.
- Take blocking database locks in the one order that the storage section of `docs/architecture.md` gives. Run every write that changes what a bank login run uses inside `LoginRunner.exclusive`. Write `config.yaml` only through `backend/src/config/`. Both assume one API server process.
- Keep every workflow at top-level `permissions: contents: read` and free of `secrets` references, and give `packages: write` only to the `publish` job in `publish.yml`; `backend/tests/repository/ci-workflow.test.ts` enforces this. Keep the Compose `stop_grace_period` of the `app` service above the server's waits at stop: 5 seconds for a sorting or forecast run (`modelRuns`), then 30 for running bank login runs.
- Import from `backend/` into `frontend/` only with `import type`; a Biome plugin in `frontend/lint/` refuses anything else.
- In the frontend, hold a bank username and PIN only in the variables of a `gcTime: 0` mutation inside the open dialog.
- Keep tests and the verifier offline. Test incomplete reads and approval challenges separately from a confirmed empty period. Halt authentication when the bank refuses the login with a FinTS `9xxx` answer that the reader can match to its login message, and when the login answer is unreadable or exceeds the reply bounds; a refusal it cannot match ends the run with `replyUncorrelated` and does not halt. Require separate authorization for a live read. Never request credentials in chat or expose credentials, raw FinTS messages, private transactions or training data in logs, Git or Nix inputs. An external model may read a user's financial data only through the MCP server, with an access token that the user created, and never credentials or raw FinTS messages.
- Write tests only when they are necessary, and keep the suite slim. Do not add a unit test for every function; cover behaviour with integration tests that exercise the functions together.
- Store bank credentials only through `postgres-bank-credentials.ts`: sealed with the session key derived from `SESSION_KEY` and bound to the login ID, never returned, logged, cached or put in `c.var`, opened only in a run, a save and the state check. Only a credential save or Done (the user's web sign-in confirmation) lifts an auth halt; never retry a refused login automatically, and the scheduled sync starts no halted login.
- Validate unattended sync before building the frontend, ML or an importer for bank export files. A synthetic pass is not live validation.
- Use Biome for TypeScript formatting and lint.
- Keep the mobile-first frontend in `frontend/` on TanStack Start with React, TypeScript, Tailwind CSS and shadcn/ui. Verify the current stable TanStack Start release and its Bun support before pinning a version. Use the application API through the typed Hono client; keep credentials and private financial data out of client bundles, static output and shared caches. Keep Python separate for ML, not banking.
- Start Python only through `backend/src/ml/python-call.ts`: input over standard input, an explicit environment without the server's secrets, and no booking text and no balance in arguments or logs.

## Environment and verification

Enter the project shell with `nix develop` or approve `.envrc` with `direnv allow`. In that shell, plain `nix build` at the flake root silently refreshes an ordinary, writable `result/` directory on success. Other Nix invocations pass through. Keep `flake.lock` in Git; `nix flake check --no-build --no-allow-import-from-derivation` checks the flake, not ING compatibility.

From `backend/`, run `bun install --no-env-file --frozen-lockfile --ignore-scripts`, `bun run --no-env-file typecheck`, `bun run --no-env-file lint`, `bun test --no-env-file` and `bun run --no-env-file verify:fints --mode=synthetic </dev/null`. The tests also need the Python environment with the fetched model file, through the `ML_PYTHON` that the dev shell sets. Tests and the verifier need PostgreSQL. In the dev shell they start a throwaway cluster in `TMPDIR`; keep it on a private local filesystem. Otherwise set `FYLGJA_TEST_DATABASE_URL` (an administrative URL) for the tests, and `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` and `DATABASE_PASSWORD` (an administrative connection) for the verifier; the role needs `CREATEDB`, because they create and drop `fylgja_test_*` databases there. The Docker image is built only in CI. After a schema change, run `bun run db:generate` and commit the migration. After a route change, run `bun run --no-env-file openapi:generate` and commit `backend/openapi/openapi.json`; a test fails on a stale file.

From `ml/` in the dev shell, run `uv sync --locked` and `./fetch-model.sh .venv/share/chronos-3-mini` in every worktree, then `ruff format --check .`, `ruff check .` and `"$ML_PYTHON" -m unittest discover -s tests -t .`. Outside it, put `uv run --locked` before `ruff` and `python`, and set `ML_PYTHON` to the full path of `ml/.venv/bin/python` for the backend tests.

From `frontend/`, after the backend install, run `bun install --no-env-file --frozen-lockfile --ignore-scripts`, `bun run --no-env-file typecheck`, `bun run --no-env-file lint` and `bun run --no-env-file test:e2e` (it builds first; Playwright uses the dev shell's Chromium, or one installed with `bunx --no-env-file playwright install --with-deps chromium` outside it). `bun run --no-env-file dev` serves the frontend on `http://localhost:5173` and proxies `/api` to an API server on port 8080 started without `PUBLIC_URL`.

## Working in this repository

- Read `.hermes/IDEA.md` if present, otherwise `IDEA.md` or `idea.md`. Follow the component choices above if older notes leave them open.
- Keep agent-only notes, evidence and handoffs under the ignored `.hermes/` directory. Verify they stay untracked and excluded from packages. Preserve `.hermes/IDEA.md` and unconsumed handoffs.
- Work on a task branch, not `main`. Keep follow-up fixes on that branch while its PR is open. Preserve unrelated changes and review the exact diff before delivery. Do not merge or rewrite history without explicit authorization.
- Keep `README.md` short and user-facing, with Summary, Installation, Usage, Architecture and License, and put reference detail in the guides under `docs/`. Keep both current with the code; when a change makes a section of `docs/architecture.md` inaccurate, update that section in the same change. Preserve `LICENSE` and third-party notices.
- Change this file only to add, change or remove a repository rule, or when a large feature changes the overall layout, setup or commands. New modules, routes, tables and fixes belong in `docs/`, not here.
- List every temporary development workaround in one open tracking issue. Open that issue with the first workaround when none is open, add each new one there when you introduce it, and remove them only as that issue describes.

## Issue-driven development

- Track all work in GitHub issues. Create a new issue before starting a new feature or a large-scale problem. Do not open issues for small problems; fix them in the current work and list them in its issue's task list.
- Handle follow-up problems that arise from an open pull request's work in that same pull request, not in a new one. Add them to the task list of the issue the pull request closes instead of opening a separate issue.
- Assign every issue to a milestone. If no existing milestone fits, ask the owner which one to use or whether to create a new one.
- Scope each issue to one process or feature. List its smaller steps or related findings as a task list in the issue body rather than as separate issues.
- Use sub-issues only for a large piece of work that splits into substantial parts, such as the pages of a new frontend.
- Reference the issue in the branch's pull request so that merging it closes the issue.
- Keep pull request descriptions to the change itself: what changed, the decisions to review and the known limits of the code. Give verification results, live-test steps and notes on what has not been run yet, such as an untested live read, to the owner in the chat, never in the pull request.
- Keep issues free of private data: no credentials, IBANs, amounts, booking text or raw FinTS messages.
