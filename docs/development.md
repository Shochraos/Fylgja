# Development

This guide is for people who work on the code: the development shell, running the server and the web app, the checks, and the files you regenerate after a change. [Architecture](architecture.md) describes the modules.

## Set up the development shell

1. Enter the shell from the repository root. It needs Nix with flakes enabled:

   ```sh
   nix develop
   ```

   If you use direnv, run `direnv allow` from the root once to load the same shell automatically.
2. Install the backend dependencies in that shell:

   ```sh
   cd backend
   bun install --no-env-file --frozen-lockfile --ignore-scripts
   ```

3. Install the frontend dependencies as well if you work on the web app. The package takes the API's types from `backend/`, so it needs both installs:

   ```sh
   cd ../frontend
   bun install --no-env-file --frozen-lockfile --ignore-scripts
   ```

4. Install the Python environment for automatic goal tags, automatic categories and the cash forecast, and fetch the model of the cash forecast into it. The backend tests need both:

   ```sh
   cd ../ml
   uv sync --locked
   ./fetch-model.sh .venv/share/chronos-3-mini
   ```

   The environment lies in `ml/.venv`, and the model file of 93 MB inside it. Every Git worktree needs its own. The script checks the files against pinned checksums and downloads only those that are missing or wrong. When `uv` creates the environment anew, the model is gone, so run the script again.

Run the installs again after every `git pull`. The backend patches one dependency, and pulling alone leaves the previous patched copy in `node_modules`.

### Documentation package

In the shell, plain `nix build` at the root silently replaces `result/` with an ordinary, writable directory, even if Nix already built the package. Other Nix invocations work as usual.

- The package contains the README with its logo, the guides and page pictures in `docs/`, and the license.
- Keep your own files out of `result/`.

## Run the server

These steps run the server in the development shell without a reverse proxy.

> The server listens on all interfaces of your machine, not only on `localhost`. Anyone who can reach port 8080 can complete the first-run setup, so create the first admin right away or block the port.

1. Set these variables in your environment:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD` | Your PostgreSQL server |
   | `SESSION_KEY` | A passphrase of 20 to 1024 characters |
   | `CONFIG_FILE` | A path in an existing directory that you can write, for example `$HOME/.local/state/fylgja/config.yaml`. The default `/config/config.yaml` exists only in the container. |
   | `PUBLIC_URL` | Unset, or `http://localhost:8080` |
   | `ML_PYTHON` | The shell sets it. Without `ml/.venv` the app tags payments to goals by a rule, sorts only bookings of known payees and forecasts the cash from averages. |

2. Run `bun run --no-env-file scripts/serve.ts` from `backend/`. Add `--debug` to print the [FinTS trace](banking-and-sync.md#debug-trace) of every bank run.
3. The server now answers the API on `http://localhost:8080`. For the setup page and the other pages, start the [frontend dev server](#work-on-the-pages) beside it, or stop it and [serve the built web app](#serve-the-built-web-app) instead. Open them under `localhost`: browsers keep the secure session cookie for it, but not every browser does so for `127.0.0.1`.

## Backend checks

Run these from `backend/`:

| Command | What it does |
| --- | --- |
| `bun run --no-env-file typecheck` | Checks the TypeScript. |
| `bun run --no-env-file lint` | Runs Biome for lint and formatting, the same check as CI. |
| `bun test --no-env-file` | Runs the tests, which need PostgreSQL and the Python environment in `ml/.venv` with the model file. |
| `bun run --no-env-file verify:fints --mode=synthetic` | Runs the [offline verifier](#offline-verifier). |

Where the tests get PostgreSQL from:

- **In the development shell** they start a throwaway cluster in the temporary directory and remove it afterwards.
- **With an existing server:** set `FYLGJA_TEST_DATABASE_URL` to an administrative connection URL. The tests then create and drop their own `fylgja_test_` databases on that server, so its role needs the `CREATEDB` privilege.

Some tests ask the real models through `ML_PYTHON`. They fail without the environment, and those of the cash forecast also without the file that `fetch-model.sh` fetches:

- **In the development shell** the variable runs the `ml/.venv` of the checkout you are in.
- **Outside the shell** set it to the full path of `ml/.venv/bin/python`, as CI does.

## Python checks

Run these from `ml/` in the development shell, which brings `ruff`:

| Command | What it does |
| --- | --- |
| `ruff format --check .` | Checks the formatting. |
| `ruff check .` | Runs the lint rules. |
| `"$ML_PYTHON" -m unittest discover -s tests -t .` | Runs the tests of the Python programs. Those of the balance model need the fetched model file. |

Outside the shell, run the same checks through `uv`, as CI does. `fetch-model.sh` needs `curl` there:

```sh
uv sync --locked
./fetch-model.sh .venv/share/chronos-3-mini
uv run --locked ruff format --check .
uv run --locked ruff check .
uv run --locked python -m unittest discover -s tests -t .
```

## Frontend

The web app in `frontend/` is a separate Bun package. The [Frontend design guide](frontend.md) holds the rules for its layout, components and colours.

### Work on the pages

1. [Start the API server](#run-the-server) with `PUBLIC_URL` unset. With `http://localhost:8080` or any other address except `http://localhost:5173` in it, the API refuses every write from port 5173, because the `Origin` header does not match.
2. Run `bun run --no-env-file dev` from `frontend/`.
3. Open `http://localhost:5173`. Vite reloads the pages as you edit them and passes every request under `/api/` on to the API server at `http://localhost:8080`.

### Frontend checks

Run the same checks as CI from `frontend/`:

| Command | What it does |
| --- | --- |
| `bun run --no-env-file typecheck` | Checks the TypeScript. |
| `bun run --no-env-file lint` | Runs Biome and the six `@shadcn/lint` rules through Oxlint. |
| `bun run --no-env-file test:e2e` | Builds the app and runs the Playwright tests in Chromium against that production build. Fixtures answer every `/api/` request, so the tests need neither the API server nor PostgreSQL. |

Where Playwright gets Chromium from:

- **In the development shell** `PLAYWRIGHT_BROWSERS_PATH` names Chromium and `FYLGJA_PLAYWRIGHT_FONTCONFIG` a font configuration for it. The shell sets them only while the Playwright version in nixpkgs equals the `@playwright/test` version that `frontend/package.json` pins. Otherwise `test:e2e` stops with a message that names both versions.
- **Outside the shell** install it once, as CI does, with `bunx --no-env-file playwright install --with-deps chromium`. `--with-deps` also installs the system libraries Chromium needs on Debian and Ubuntu.

### Serve the built web app

The container serves the built web app from the API server. To do the same locally:

1. Run `bun run --no-env-file build` in `frontend/`.
2. Start the server from `backend/` with `FRONTEND_DIR` naming the build output. A relative path counts from the directory you start the server in:

   ```sh
   FRONTEND_DIR=../frontend/dist bun run --no-env-file scripts/serve.ts
   ```

3. Open `http://localhost:8080`. The server now answers every `GET` and `HEAD` request outside `/api/` with the web app.

- Without `FRONTEND_DIR` the server serves only the API, and every other path answers the JSON 404.
- If the directory holds no `server/server.js` from a frontend build, the server prints a message that names the variable and stops with exit status 2.

### Screenshots

The pictures in [`docs/screenshots/`](screenshots/README.md) show the real pages with the data of the test fixtures. After a change that shows on a page:

1. For a new page, add an entry to `frontend/tests/screenshots/pages.ts` and to `docs/screenshots/README.md`.
2. Run this from `frontend/` in the development shell, because another browser version can draw an unchanged page differently:

   ```sh
   bun run --no-env-file screenshots
   ```

3. Commit the pictures that changed. No CI job compares them.

The command builds the app, opens every page against the mocked API on a fixed day and rewrites every picture. Like the tests, it needs neither the API server nor PostgreSQL.

## OpenAPI file

After you change a route, run `bun run --no-env-file openapi:generate` from `backend/` in the development shell and commit the new file. A test fails while the committed file differs from a fresh generation.

## Offline verifier

The verifier runs the real bank reader against a simulated ING bank and never contacts ING. Run it from `backend/` in the development shell:

```sh
bun run --no-env-file verify:fints --mode=synthetic
```

All displayed rows and balances are invented. A passing run does not establish that ING will return the same data or allow unattended access.

### What it checks

1. It reads two identical purchases, then the same period after a one-cent refund, then the same again. It should add two bookings, then one, then none on replay. The database then holds three bookings.
2. An interrupted or incomplete read or a failed commit must leave the saved checkpoint unchanged.
3. The last check runs the same reader through the API server on its own scratch database:
   1. It creates the first admin, adds a bank login with the simulated credentials, lists it, tracks the giro account, starts a sync, waits for it and reads the bookings.
   2. It switches the login's automatic sync on for the next minute and lets the [scheduled sync](banking-and-sync.md#scheduled-sync) reach that minute. That must start the login once and read the giro account again from its checkpoint.
   3. It marks the login as halted with an overdue web sign-in and presses Done. That must lift the halt, record the current time and leave the web sign-in `ok`.

The line of the last check names only counts and the web sign-in status.

### Which database it uses

- **Without `DATABASE_PASSWORD`** it starts its own throwaway PostgreSQL cluster in the local temporary directory and removes it afterwards. If `TMPDIR` points into a shared checkout, choose a private local temporary directory instead.
- **With `DATABASE_PASSWORD`** it connects with `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` and `DATABASE_PASSWORD`, with the same defaults as the app. It creates and drops its own `fylgja_test_` databases there and never touches other databases, so the role needs the `CREATEDB` privilege. Point it at a test server, not at the database that holds your bookings.

### Read a real account from your own script

A live read needs the owner's separate approval. Compose `createIngConnection(profile, createIngTransport())` with `syncLogin` and a `PostgresAccountStore`.

- The profile takes the application's registered FinTS product ID, the online-banking username and password, up to ten accounts, each with a local account key and an ING IBAN, and up to ten depots, each with a depot key and a depot number.
- Provide login inputs from your own local secret storage, not from command-line arguments, Git, or a shared `.env` file.
