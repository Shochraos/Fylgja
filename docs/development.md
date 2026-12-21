# Development

With Nix flakes enabled, enter the development environment from the repository root:

```sh
nix develop
```

If you use direnv, run `direnv allow` from the root to load the same shell automatically. In this environment, plain `nix build` at the root silently replaces `result/` with an ordinary, writable directory, even if Nix already built the package. The package contains the README with its logo, the guides and page pictures in `docs/`, and the license. Keep your own files out of `result/`. Other Nix invocations work as usual.

Install the backend dependencies in that shell:

```sh
cd backend
bun install --no-env-file --frozen-lockfile --ignore-scripts
```

Run the same command again after every `git pull`. The backend patches one dependency, and pulling alone leaves the previous patched copy in `node_modules`.

The backend uses Biome for lint and formatting. Run `bun run --no-env-file lint` from `backend/` to run the same check as CI.

To run the server in the development shell without a reverse proxy, set `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` and `DATABASE_PASSWORD` for your PostgreSQL server and `SESSION_KEY` in your environment. Set `CONFIG_FILE` to a path in an existing directory that you can write, for example `$HOME/.local/state/fylgja/config.yaml`; the default `/config/config.yaml` exists only in the container. Leave `PUBLIC_URL` unset or set it to `http://localhost:8080`, and run `bun run --no-env-file scripts/serve.ts` from `backend/`; add `--debug` to print the [FinTS trace](banking-and-sync.md#debug-trace) of every bank run. Open it as `http://localhost:8080`: browsers keep the secure session cookie for `localhost`, but not every browser does so for `127.0.0.1`.

The backend tests need PostgreSQL. In the development shell, `bun test --no-env-file` starts a throwaway PostgreSQL cluster in the temporary directory and removes it afterwards. To use an existing server instead, set `FYLGJA_TEST_DATABASE_URL` to an administrative connection URL. The tests then create and drop their own `fylgja_test_` databases on that server, so its role needs the `CREATEDB` privilege.

## Frontend

The web app in `frontend/` is a separate Bun package. The [Frontend design guide](frontend.md) holds the rules for its layout, components and colours. The package takes the API's types from `backend/`, so install the backend dependencies as well as its own in the development shell. Run the install again after every `git pull`:

```sh
cd frontend
bun install --no-env-file --frozen-lockfile --ignore-scripts
```

To work on the pages, start the API server as described above, with `PUBLIC_URL` unset. Then run `bun run --no-env-file dev` from `frontend/` and open `http://localhost:5173`. Vite reloads the pages as you edit them and passes every request under `/api/` on to the API server at `http://localhost:8080`. Keep the public URL unset here: with it set, the API refuses every write from port 5173, because the `Origin` header no longer matches.

Run the same checks as CI from `frontend/`:

- `bun run --no-env-file typecheck` checks the TypeScript.
- `bun run --no-env-file lint` runs Biome and the six `@shadcn/lint` rules through Oxlint.
- `bun run --no-env-file test:e2e` builds the app and runs the Playwright tests in Chromium against that production build. The tests answer every `/api/` request with fixtures, so they need neither the API server nor PostgreSQL.

The development shell provides Chromium for Playwright and a font configuration for it, through `PLAYWRIGHT_BROWSERS_PATH` and `FYLGJA_PLAYWRIGHT_FONTCONFIG`. It does so only while the Playwright version in nixpkgs equals the `@playwright/test` version that `frontend/package.json` pins; otherwise `test:e2e` stops with a message that names both versions. Outside the development shell, install Chromium once with `bunx --no-env-file playwright install --with-deps chromium`, as CI does; `--with-deps` also installs the system libraries Chromium needs on Debian and Ubuntu.

The container serves the built web app from the API server. To do the same locally, run `bun run --no-env-file build` in `frontend/`, then start the server from `backend/` with `FRONTEND_DIR` naming the build output, for example `FRONTEND_DIR=../frontend/dist bun run --no-env-file scripts/serve.ts`; a relative path counts from the directory you start the server in. The server then answers every `GET` and `HEAD` request outside `/api/` with the web app at `http://localhost:8080`. Without the variable it serves only the API, and every other path answers the JSON 404. If the directory holds no `server/server.js` from a frontend build, the server prints a message that names the variable and stops with exit status 2.

### Screenshots

The pictures in [`docs/screenshots/`](screenshots/README.md) show the real pages with the data of the test fixtures. After a change that shows on a page, run this from `frontend/` and commit the pictures that changed:

```sh
bun run --no-env-file screenshots
```

It builds the app, opens every page against the mocked API on a fixed day and rewrites every picture. Like the tests, it needs neither the API server nor PostgreSQL. Run it in the development shell, because another browser version can draw pages differently that you did not change. No CI job compares the pictures. A new page needs an entry in `frontend/tests/screenshots/pages.ts` and in `docs/screenshots/README.md`.

## OpenAPI file

After you change a route, run `bun run --no-env-file openapi:generate` from `backend/` in the development shell and commit the new file; a test fails while the committed file differs from a fresh generation.

## Offline verifier

Run `bun run --no-env-file verify:fints --mode=synthetic` from `backend/` in the development shell. The verifier starts with two identical purchases, then reads the same period after a one-cent refund. It should add two bookings, then one, then none on replay, and the database then holds three bookings. All displayed rows and balances are invented. The last check runs the same reader through the API server on its own scratch database: it creates the first admin, adds a bank login with the simulated credentials, lists it, tracks the giro account, starts a sync, waits for it and reads the bookings. It then switches the login's automatic sync on for the next minute and lets the [scheduled sync](banking-and-sync.md#scheduled-sync) reach that minute, which must start the login once and read the giro account again from its checkpoint. Last, it marks the login as halted with an overdue web sign-in and presses Done, which must lift the halt, record the current time and leave the web sign-in `ok`. Its line names only counts and the web sign-in status. An interrupted or incomplete read or a failed commit must leave the saved checkpoint unchanged. A passing run does not establish that ING will return the same data or allow unattended access.

Without `DATABASE_PASSWORD`, the verifier starts its own throwaway PostgreSQL cluster in the local temporary directory and removes it afterwards. If `TMPDIR` points into a shared checkout, choose a private local temporary directory instead. With `DATABASE_PASSWORD` set, the verifier connects with `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` and `DATABASE_PASSWORD`, with the same defaults as the app, and uses that server instead: it creates and drops its own `fylgja_test_` databases there and never touches other databases. That role needs the `CREATEDB` privilege. Point it at a test server, not at the database that holds your bookings.

The verifier never contacts ING. For a separately authorized owner-local integration, compose `createIngConnection(profile, createIngTransport())` with `syncLogin` and a `PostgresAccountStore`. The profile takes the application's registered FinTS product ID, the online-banking username and password, and up to ten accounts, each with a local account key and an ING IBAN. Provide login inputs from your own local secret storage, not from command-line arguments, Git, or a shared `.env` file.
