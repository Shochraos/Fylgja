# Development

With Nix flakes enabled, enter the development environment from the repository root:

```sh
nix develop
```

If you use direnv, run `direnv allow` from the root to load the same shell automatically. In this environment, plain `nix build` at the root silently replaces `result/` with an ordinary, writable directory, even if Nix already built the package. The package contains the README, the guides in `docs/` and the license. Keep your own files out of `result/`. Other Nix invocations work as usual.

Install the backend dependencies in that shell:

```sh
cd backend
bun install --no-env-file --frozen-lockfile --ignore-scripts
```

Run the same command again after every `git pull`. The backend patches one dependency, and pulling alone leaves the previous patched copy in `node_modules`.

The backend uses Biome for lint and formatting. Run `bun run --no-env-file lint` from `backend/` to run the same check as CI.

To run the server in the development shell without a reverse proxy, set `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` and `DATABASE_PASSWORD` for your PostgreSQL server and `FINANCE_TRACKER_SESSION_KEY` in your environment. Set `FINANCE_TRACKER_CONFIG_FILE` to a path in an existing directory that you can write, for example `$HOME/.local/state/finance-tracker/config.yaml`; the default `/config/config.yaml` exists only in the container. Leave `FINANCE_TRACKER_PUBLIC_URL` unset or set it to `http://localhost:8080`, and run `bun run --no-env-file scripts/serve.ts` from `backend/`. Open it as `http://localhost:8080`: browsers keep the secure session cookie for `localhost`, but not every browser does so for `127.0.0.1`.

The tests need PostgreSQL. In the development shell, `bun test --no-env-file` starts a throwaway PostgreSQL cluster in the temporary directory and removes it afterwards. To use an existing server instead, set `FINANCE_TRACKER_TEST_DATABASE_URL` to an administrative connection URL. The tests then create and drop their own `ft_test_` databases on that server, so its role needs the `CREATEDB` privilege.

## OpenAPI file

After you change a route, run `bun run --no-env-file openapi:generate` from `backend/` in the development shell and commit the new file; a test fails while the committed file differs from a fresh generation.

## Offline verifier

Run `bun run --no-env-file verify:fints --mode=synthetic` from `backend/` in the development shell. The verifier starts with two identical purchases, then reads the same period after a one-cent refund. It should add two bookings, then one, then none on replay, and the database then holds three bookings. All displayed rows and balances are invented. The last check runs the same reader through the API server on its own scratch database: it creates the first admin, adds a bank login with the simulated credentials, lists it, tracks the giro account, starts a sync, waits for it and reads the bookings. It then runs one pass of the [scheduled sync](banking-and-sync.md#scheduled-sync), which must start the login once and read the giro account again from its checkpoint. Last, it marks the login as halted with an overdue web sign-in and presses Done, which must lift the halt, record the current time and leave the web sign-in `ok`. Its line names only counts and the web sign-in status. An interrupted or incomplete read or a failed commit must leave the saved checkpoint unchanged. A passing run does not establish that ING will return the same data or allow unattended access.

Without `DATABASE_PASSWORD`, the verifier starts its own throwaway PostgreSQL cluster in the local temporary directory and removes it afterwards. If `TMPDIR` points into a shared checkout, choose a private local temporary directory instead. With `DATABASE_PASSWORD` set, the verifier connects with `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` and `DATABASE_PASSWORD`, with the same defaults as the app, and uses that server instead: it creates and drops its own `ft_test_` databases there and never touches other databases. That role needs the `CREATEDB` privilege. Point it at a test server, not at the database that holds your bookings.

The verifier never contacts ING. For a separately authorized owner-local integration, compose `createIngConnection(profile, createIngTransport())` with `syncLogin` and a `PostgresAccountStore`. The profile takes the application's registered FinTS product ID, the online-banking username and password, and up to ten accounts, each with a local account key and an ING IBAN. Provide login inputs from your own local secret storage, not from command-line arguments, Git, or a shared `.env` file.
