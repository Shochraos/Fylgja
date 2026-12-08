# Finance Tracker

## Summary

A personal financial planner for ING Deutschland accounts. The backend has a read-only ING FinTS adapter and stores bookings, balances and sync state in PostgreSQL. An owner-run live check reads one closed period from your own accounts. An offline verifier runs the same reader against a simulated ING bank. A JSON API with users, sign-in and per-user access serves the saved data. Through the API, a user can also store an ING login, choose the accounts and depots to track and start a sync on request, and the server also syncs each bank login that is ready once a day on its own; that path has run only against the simulated bank so far. Unattended sync is not yet verified against ING, and there is no dashboard yet.

## Installation

### Docker

The app runs in a container: the API server is its main process, and the live check runs inside the same container. You need Docker with Compose 2.20 or later, or rootless Podman with `podman compose`. With Podman, enable its API socket once with `systemctl --user enable --now podman.socket`; `podman compose` must use Docker Compose 2.20 or later as its provider. The commands below use Docker; with Podman, replace `docker` with `podman` in every command. All commands run from the repository root.

Create your private configuration file from the template. `.env` is ignored by Git and must stay on your machine:

```sh
cp .env.example .env
chmod 600 .env
```

Open `.env` in a text editor and replace every placeholder, so that your values never become shell commands or land in your shell history. Every value is plain text that you type yourself; no line needs a generated key or a connection URL. The server and the live check refuse the placeholder passphrase, and the live check refuses the placeholder IBAN. Nothing checks the placeholder password, so replace `CHANGE_ME` in `DATABASE_PASSWORD` too: the PostgreSQL container takes whatever value it finds on its first start.

| Setting | Required | Default | Purpose |
| --- | --- | --- | --- |
| `DATABASE_PASSWORD` | Required | none | Password of the database user. The PostgreSQL container sets it on its first start. |
| `FINANCE_TRACKER_SESSION_KEY` | Required | none | A passphrase of 20 to 1024 characters that encrypts the stored username and PIN of each bank login, the FinTS session and the OIDC client secret. Read [the session passphrase](#the-session-passphrase) before you lose or change it. |
| `FINANCE_TRACKER_PUBLIC_URL` | Optional | none | The `https://` address users open through your [reverse proxy](#reverse-proxy), without a path. OIDC needs it. |
| `FINANCE_TRACKER_TRUSTED_PROXY` | Optional | none | The address of the reverse proxy as the container sees it. The [reverse proxy section](#reverse-proxy) explains how to find it. Delete the line if you do not know the address yet. |
| `DATABASE_HOST` | Optional | `postgres` | Host name or address of the database server. An absolute path, such as `/run/postgresql`, names the directory of its Unix socket. |
| `DATABASE_PORT` | Optional | `5432` | Port of the database server, 1 to 65535. |
| `DATABASE_NAME` | Optional | `finance` | Name of the database. |
| `DATABASE_USER` | Optional | `finance` | Database user. |

Leave out the four `DATABASE_HOST` to `DATABASE_USER` lines for the PostgreSQL container; you need them only for your [own PostgreSQL server](#own-postgresql-server). An empty line counts as missing and gets the default.

Compose reads `.env` line by line and treats a few characters in an unquoted value specially. A password or passphrase must therefore not contain `$`, must not contain a space followed by `#`, must not start or end with whitespace such as a space or a tab, and must not start with a quote (`'` or `"`). Everything else, including letters, digits, `@`, `:`, `/`, `#`, `%`, `?`, `&` and other punctuation, reaches the app unchanged. Do not put quotes around a value. Do not export `DATABASE_PASSWORD` in the shell you run `docker compose` from: Compose then gives the shell value to the PostgreSQL container, while the app reads the value in `.env`.

The live check also reads these lines:

- `FINANCE_TRACKER_ACCOUNTS` lists the ING accounts to read, as `name=IBAN` entries separated by commas, for example `my-giro=DE…,my-extra=DE…`. It takes 1 to 10 entries. Each name is a stable local name for that account; keep it unchanged once any command has used it, and use each name and each IBAN only once. Each IBAN must be an ING IBAN, such as a Girokonto or an Extra-Konto; the live check verifies the ING bank code and checksum before it asks for anything. Run the [`accounts` command](#live-check-on-your-own-machine) to see which accounts your login can read.
- An older `.env` with `FINANCE_TRACKER_ACCOUNT_KEY` and `FINANCE_TRACKER_IBAN` still works and is read as a list with one entry. Set either `FINANCE_TRACKER_ACCOUNTS` or that pair, not both. When you switch to `FINANCE_TRACKER_ACCOUNTS`, use your old `FINANCE_TRACKER_ACCOUNT_KEY` value, exactly as written, as the name of that account. A new name for an IBAN that the database already knows, from any earlier command, is refused with `failed (accountKeyMismatch)`.
- `FINANCE_TRACKER_DEPOTS` lists the ING securities depots for the [`depot` command](#live-check-on-your-own-machine) as `name=depot number` entries. Delete the line if you have no depot; the other commands do not need it.

The FinTS product ID, the scheduled sync, registration and OIDC are not in `.env`. They live in [`config.yaml`](#app-settings-in-configyaml), and an admin changes them through the API.

Your ING username and PIN never go into `.env`. The live check asks for them at hidden prompts on every read. A bank login that you add through the [API](#bank-logins-and-sync-now) stores them in the database, encrypted with `FINANCE_TRACKER_SESSION_KEY`.

Build the image with `docker compose build app`. Rebuild it after every `git pull`. The image contains the backend, its production dependencies with the patched `lib-fints`, and the database migrations. Then start the PostgreSQL container and the API server:

```sh
docker compose up -d
```

The server reads `.env`, then reads `config.yaml` or writes the default file on the first start, waits for the database, applies pending migrations, then prints `Listening on port 8080.` Read its messages with `docker compose logs app`. While the database is not reachable yet, it prints `Waiting up to 30 seconds for the database.` If a setting in `.env` is missing or invalid, the server prints one message that names the setting and stops; fix the value and run `docker compose up -d` again. A problem with `config.yaml` stops it the same way, as described in [App settings in config.yaml](#app-settings-in-configyaml). Compose publishes the server only on `127.0.0.1:8080` of your machine; you can [choose another host port](#another-host-port). Other machines reach it through your [reverse proxy](#reverse-proxy). Then create the first admin, as described in [Users and sign-in](#users-and-sign-in). Do this right after the first start: whoever completes the setup first becomes the admin.

The PostgreSQL container keeps its data in the `postgres-data` volume, which Compose names after the project, for example `finance-tracker_postgres-data`. It publishes no port, so only the other containers of this project can reach it, under the name `postgres`. `docker compose down` stops and removes both containers and keeps the volumes. Adding `--volumes` to that command deletes all saved bookings and `config.yaml`.

The live check waits up to 30 seconds for the database before it reports that the database is unavailable, and so does the server. This applies to the PostgreSQL container and to your [own PostgreSQL server](#own-postgresql-server).

The PostgreSQL container reads `DATABASE_PASSWORD` only when it creates the volume for the first time. Changing the value in `.env` later does not change the password. To change it, set the new password in the database first, then put it into `DATABASE_PASSWORD` and run `docker compose up -d --force-recreate app`. Open an interactive `psql` session:

```sh
docker compose exec postgres psql -U finance -d finance
```

At the `finance=#` prompt, type `\password finance`, enter the new value twice at the hidden prompts, then type `\q`. The password never appears on a command line or in your shell history. Follow the `.env` rules above when you choose it.

The app container runs as an unprivileged user with a read-only file system, no Linux capabilities and no privilege escalation; it can write only to `/tmp` and to the `config` volume. `docker compose stop` reaches the server through a small init process, and the server finishes open requests before it exits. It also waits up to 30 seconds for a listing or sync started through the API to finish. Compose gives the container 40 seconds (`stop_grace_period: 40s`) before it kills it. A run that is still going when the server stops counts as interrupted; see [Bank logins and Sync now](#bank-logins-and-sync-now). Every start of the server or of a live check command applies pending migrations first.

### App settings in config.yaml

The settings that an admin changes live in `config.yaml`: the scheduled sync, the FinTS product ID, registration and OIDC. Under Compose the file is `/config/config.yaml` in the `config` volume, which Compose names after the project, for example `finance-tracker_config`. `FINANCE_TRACKER_CONFIG_FILE` sets another full path; Compose does not need it. When the file does not exist, the server writes this default on its first start:

```yaml
version: 1
sync:
  enabled: true
  time: 06:00
fints:
  productId: null
registration:
  open: false
oidc: null
```

Every key must be present:

- `version` is the format of the file. Only `1` exists.
- `sync.enabled` switches the [scheduled sync](#bank-logins-and-sync-now) on (`true`) or off (`false`). `sync.time` is its daily time as `HH:MM`, two digits each, in 24-hour Europe/Berlin time.
- `fints.productId` is the application's registered FinTS product ID: 1 to 25 letters, digits, `_` or `-`, or `null`. While `fints.productId` is `null`, the server still starts, but every listing or sync of a login with stored credentials ends with `bankAccessUnconfigured` and sends nothing to ING. The live check uses only this key, and only for `read`, `accounts` and `depot`. For these three it still checks the whole file and stops with the same message as the server if the file is invalid. Without a product ID, or before the app has created the file, they stop with `Set the FinTS product ID first: start the app once, then set productId through PUT /api/admin/settings.`
- `registration.open` says whether anyone who can reach the app may [register](#users-and-sign-in).
- `oidc` is `null` or the OIDC provider with `issuer`, `clientId`, `label` and `clientSecret`. The server encrypts `clientSecret` with the [session passphrase](#the-session-passphrase) before it writes it, so set OIDC only through the API.

An admin shows the settings with `GET /api/admin/settings` and changes them with `PUT /api/admin/settings`; the [API section](#api) lists the fields. The server checks every part of a change first and then writes the file once: it writes a new file next to the old one and renames it over `config.yaml`, so a failed or interrupted write leaves the old file complete. A change with one invalid part changes nothing. A change applies without a restart: the next listing or sync uses the new product ID, and the scheduled sync plans its next pass at the new time. If the file cannot be written, the answer is `settingsWriteFailed` and nothing changes. Before the frontend exists, set the product ID and the sync with `curl`, in the bash session from [Users and sign-in](#users-and-sign-in) with `URL` and `JAR` set and signed in as an admin. Replace `<product ID>` with your product ID:

```bash
curl -fsS -b "$JAR" -H 'Content-Type: application/json' -H "Origin: $URL" -X PUT -d '{"productId": "<product ID>", "sync": {"enabled": true, "time": "06:00"}}' "$URL/api/admin/settings"
curl -fsS -b "$JAR" "$URL/api/admin/settings"
```

The first command answers `204` without a body. The second shows the saved settings; it shows whether a client secret is set, but never the secret.

You can also edit the file by hand. The server reads it only when it starts, so a hand edit applies at the next start. A change through the API rewrites the whole file from the settings the server holds and overwrites a hand edit made while it runs. That rewrite also drops comments. The file must be a regular file. The server follows a symbolic link when it reads, but the first change through the API replaces the link with a regular file, and the link's old target keeps its old content. If a key appears twice, the server does not notice and uses the last one. Under Compose the file is inside the volume. Stop the app with `docker compose stop app`, copy the file out with the `config.yaml` backup command from [Backups](#backups), edit `config-backup.yaml`, copy it back with the `config.yaml` restore command from the same section, and start the app with `docker compose up -d`.

At every start the server checks the whole file. Any problem stops it with exit code 2 and one of these messages, which never show a value from the file:

- `Could not read config.yaml. It must be a regular UTF-8 file of at most 64 KiB that the app can read.`
- `Could not create config.yaml. The app needs write access to its directory.` The directory must be writable by the container user `bun`; the `config` volume is.
- `config.yaml is not valid YAML with settings at the top level.`
- `config.yaml contains a setting the app does not know. Remove it.` The message does not name the setting.
- `config.yaml has a version this app does not support.` An empty `version:` counts as an unsupported version.
- `config.yaml: sync.time is missing or has an invalid value.` names the key, here `sync.time`.

An OIDC client secret that the current passphrase cannot decrypt does not stop the server; OIDC is then off until an admin saves the secret again.

### Own PostgreSQL server

You can use your own PostgreSQL server instead of the PostgreSQL container. Create `compose.override.yaml` next to `docker-compose.yml`. Compose reads it with every command, and Git ignores it:

```yaml
services:
  postgres:
    profiles: [disabled]
```

Compose starts a service with a profile only when that profile is active or you name the service, so `docker compose up -d` without a service name starts only the app. Then set `DATABASE_HOST`, and if they differ from the defaults `DATABASE_PORT`, `DATABASE_NAME` and `DATABASE_USER`, in `.env`, and set `DATABASE_PASSWORD` to the password of that user. Inside the container, `localhost` is the container itself, so use a host name or address that the container can reach. If the server runs in a container on another network, add that network to the app in the same file; the steps for the own server in `.github/workflows/backend.yml` show such a file.

Each start applies the migrations, and the migration tool first runs `CREATE SCHEMA IF NOT EXISTS "drizzle"`. The user therefore needs the `CREATE` privilege on the database itself, not only on a schema, on every start, and must be allowed to create tables in that database.

The app always connects without TLS, so use a server on the same machine or on a network you trust. It removes `PGHOST`, `PGSSLMODE` and every other variable that starts with `PG` from its environment before it connects, and reads only the `DATABASE_` settings above.

### Another host port

The app always listens on port 8080 inside its container, and Compose publishes that port on `127.0.0.1:8080`. To publish another port of your machine, for example 9090, put this into `compose.override.yaml`, in the same file as the lines for an own server if you have them:

```yaml
services:
  app:
    ports: !override
      - '127.0.0.1:9090:8080'
```

`!override` replaces the port list; without it, Compose adds the new entry and also keeps `127.0.0.1:8080`. It needs Compose 2.24.4 or later. Run `docker compose up -d` again, then point your reverse proxy at the new port. Without a public URL, open the app as `http://localhost:9090`.

### Reverse proxy

Users reach the app over HTTPS through your own reverse proxy. The proxy must:

- terminate TLS for the address users open, for example `https://finance.example.internal`;
- forward every request under `/api/` over plain HTTP to `127.0.0.1:8080`, or to the [host port](#another-host-port) you chose, with its path, its `Origin`, `Cookie` and `Content-Type` headers and the `Set-Cookie` header of the answer unchanged;
- set `X-Forwarded-For` to the address of the client.

Set `FINANCE_TRACKER_PUBLIC_URL` to the `https://` address users open, without a path. The server accepts a write only when its `Origin` header equals this address, and it builds the OIDC redirect address from it. An `http://` address is accepted only for `localhost` and `127.0.0.1`. The server never reads `X-Forwarded-Proto` or `X-Forwarded-Host`.

Set `FINANCE_TRACKER_TRUSTED_PROXY` to the address from which the container sees the proxy's connections. It takes IP addresses or CIDRs, separated by commas. The server reads `X-Forwarded-For` only on connections from these addresses and uses the client address to limit failed sign-ins. Without the setting, it ignores the header and counts every client behind the proxy as one. List only addresses that clients cannot connect from directly, because a listed address can claim any client address.

Under Docker, a proxy on the same machine reaches the container through the gateway of the project's network. Show that address with `docker network inspect finance-tracker_default --format '{{range .IPAM.Config}}{{.Gateway}}{{end}}'`; Compose names the network after the project directory. The value `172.17.0.1` in `.env.example` is the gateway of Docker's default network and is only a placeholder. If the proxy runs in a container on the same network, use that container's address instead. Under rootless Podman, the address the app sees depends on the rootless network setup and can be the same for every client. Use the address the app actually sees for the proxy's connections. If you cannot confirm it, delete the line; sign-in limits then count all clients together.

Both settings are read when the server starts. After changing them, run `docker compose up -d --force-recreate app`. An invalid value stops the server with a message that names the setting.

### Upgrading from an earlier version

This version keeps the app settings in `config.yaml` and starts them fresh: it copies nothing from the old `.env` or from the database. After the upgrade, registration and OIDC are off, no FinTS product ID is set, and the scheduled sync runs at 06:00. Bookings, balances, checkpoints, users and bank logins stay in the database. Upgrade like this:

1. Rewrite `.env` from `.env.example`, as described in [Docker](#docker). If you edit your old file instead, delete the lines `COMPOSE_PROFILES`, `DATABASE_URL`, `POSTGRES_PASSWORD`, `FINANCE_TRACKER_SYNC_TIME`, `FINANCE_TRACKER_PRODUCT_ID` and `FINANCE_TRACKER_PORT`; the app ignores them. Carry over `FINANCE_TRACKER_PUBLIC_URL`, `FINANCE_TRACKER_TRUSTED_PROXY` and the live check's account and depot lines.
2. Set `DATABASE_PASSWORD` to your old `POSTGRES_PASSWORD` value. The PostgreSQL container keeps the password from its first start; change it afterwards as described in [Docker](#docker) if you like. With your own server, copy the host, port, database name, user and password from your old `DATABASE_URL` into the `DATABASE_` lines, without the percent-encoding of the URL, and create `compose.override.yaml` as described in [Own PostgreSQL server](#own-postgresql-server). An `sslmode` in the old URL has no replacement: the app connects without TLS.
3. Set `FINANCE_TRACKER_SESSION_KEY` to a passphrase of at least 20 characters. The app now reads every value as a passphrase, so even your old `openssl` key gives a different encryption key, and everything encrypted with the old key becomes unreadable once.
4. Rebuild the image with `docker compose build app` and start with `docker compose up -d`.
5. Sign in as an admin and set the product ID and the scheduled sync with `PUT /api/admin/settings`, as shown in [App settings in config.yaml](#app-settings-in-configyaml). Switch registration on again if you used it. If you use OIDC, save its settings again, including the client secret.
6. Save the username and PIN of every bank login again with `PUT /api/bank-logins/:id/credentials`. Until then the login shows `credentials: "unreadable"`.
7. For the live check's login, run `docker compose exec -it app live-check reset-auth --discard-session`. The next `read` or `accounts` logs in as a new installation, and ING registers it as a new device.

### Development

With Nix flakes enabled, enter the development environment from the repository root:

```sh
nix develop
```

If you use direnv, run `direnv allow` from the root to load the same shell automatically. In this environment, plain `nix build` at the root silently replaces `result/` with an ordinary, writable directory, even if Nix already built the package. The package contains only this README and the license. Keep your own files out of `result/`. Other Nix invocations work as usual.

Install the backend dependencies in that shell:

```sh
cd backend
bun install --no-env-file --frozen-lockfile
```

Run the same command again after every `git pull`. The backend patches one dependency, and pulling alone leaves the previous patched copy in `node_modules`.

The backend uses Biome for lint and formatting. Run `bun run --no-env-file lint` from `backend/` to run the same check as CI.

To run the server in the development shell without a reverse proxy, set `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` and `DATABASE_PASSWORD` for your PostgreSQL server and `FINANCE_TRACKER_SESSION_KEY` in your environment. Set `FINANCE_TRACKER_CONFIG_FILE` to a path in an existing directory that you can write, for example `$HOME/.local/state/finance-tracker/config.yaml`; the default `/config/config.yaml` exists only in the container. Leave `FINANCE_TRACKER_PUBLIC_URL` unset or set it to `http://localhost:8080`, and run `bun run --no-env-file scripts/serve.ts` from `backend/`. Open it as `http://localhost:8080`: browsers keep the secure session cookie for `localhost`, but not every browser does so for `127.0.0.1`.

The tests need PostgreSQL. In the development shell, `bun test --no-env-file` starts a throwaway PostgreSQL cluster in the temporary directory and removes it afterwards. To use an existing server instead, set `FINANCE_TRACKER_TEST_DATABASE_URL` to an administrative connection URL. The tests then create and drop their own `ft_test_` databases on that server, so its role needs the `CREATEDB` privilege.

## Usage

Run `bun run --no-env-file verify:fints --mode=synthetic` from `backend/` in the development shell. The verifier starts with two identical purchases, then reads the same period after a one-cent refund. It should add two bookings, then one, then none on replay, and the database then holds three bookings. All displayed rows and balances are invented. The last check runs the same reader through the API server on its own scratch database: it creates the first admin, adds a bank login with the simulated credentials, lists it, tracks the giro account, starts a sync, waits for it and reads the bookings. It then runs one pass of the [scheduled sync](#bank-logins-and-sync-now), which must start the login once and read the giro account again from its checkpoint. Last, it marks the login as halted with an overdue web sign-in and presses Done, which must lift the halt, record the current time and leave the web sign-in `ok`. Its line names only counts and the web sign-in status. An interrupted or incomplete read or a failed commit must leave the saved checkpoint unchanged. A passing run does not establish that ING will return the same data or allow unattended access.

Without `DATABASE_PASSWORD`, the verifier starts its own throwaway PostgreSQL cluster in the local temporary directory and removes it afterwards. If `TMPDIR` points into a shared checkout, choose a private local temporary directory instead. With `DATABASE_PASSWORD` set, the verifier connects with `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` and `DATABASE_PASSWORD`, with the same defaults as the app, and uses that server instead: it creates and drops its own `ft_test_` databases there and never touches other databases. That role needs the `CREATEDB` privilege. Point it at a test server, not at the database that holds your bookings.

The verifier never contacts ING. For a separately authorized owner-local integration, compose `createIngConnection(profile, createIngTransport())` with `syncLogin` and a `PostgresAccountStore`. The profile takes the application's registered FinTS product ID, the online-banking username and password, and up to ten accounts, each with a local account key and an ING IBAN. Provide login inputs from your own local secret storage, not from command-line arguments, Git, or a shared `.env` file.

`syncAccount` saves the bookings in the window, the booked balance, the statement's closing balance on the window end, the new checkpoint and the account's pending entries in one database transaction. If the database refuses those writes, it returns `deliveryFailed`, and neither the bookings, the checkpoint nor the saved pending entries change. If the connection is lost or the final COMMIT fails, the outcome is unknown: the command reports `failed (stateWriteFailed)`, and the next command returns `recoveryRequired` with `interruptedRun`. Follow the [recovery steps](#interrupted-runs). Bookings are stored as an insert-or-update by `id`.

Sync matches bookings by booking date, value date, amount and currency. It updates changed descriptions or bank references under the matched ID. Bookings with the same key get distinct IDs. Sync matches unchanged text first, then assigns the remaining IDs in read order. If two same-key bookings both change text, their IDs can swap. If a different booking replaces one with the same key, sync can treat that as a text edit. IDs also depend on the account key: use a stable key that no other account in the same database uses.

If the reader throws, sync saves nothing, leaves the checkpoint unchanged and returns `failed` with `readerThrew`. If the process stops during a read, the database keeps a record of the unfinished run, and the next sync returns `recoveryRequired`. Follow the [recovery steps](#interrupted-runs) below.

After `deliveryFailed`, retry the same window. Once a checkpoint exists, a window that starts after it returns `incomplete` with `windowSkipsCheckpoint`. Before the first successful sync, nothing enforces this. Retrying with the same bookings in the same order assigns the same IDs. Retry before the dates fall outside the bank's lookback period.

The reader requests closed booking dates within the period the bank advertises. It accepts MT940 and CAMT.052.001.08 statements that identify the requested account, reconcile their booked balances and cover the requested end date. A period without bookings, which ING answers with code 3010 and a statement without bookings, counts as complete; code 3010 without such a statement still fails the read. It also checks the list of pending entries that can come with a statement (MT942, or camt.052 entries with status `PDNG`), and a damaged pending list fails that account's read. A later balance does not prove that missing statement days were empty. If approval is required, the reader stops without submitting or polling for a TAN. A `9xxx` reply during login halts authentication. An unreadable login reply also halts authentication. Sync won't try again until you [reset authentication](#interrupted-runs). [ING's FinTS help](https://www.ing.de/hilfe/log-in/fints/) distinguishes the Girokonto's 90-day transaction lookback from the separate requirement to log in to online banking every 90 days. A successful read alone does not prove unattended sync: compare an initial read locally, then repeat from a fresh process after a new booking appears.

### Users and sign-in

The app has users with their own data. Other users cannot see your bank logins, accounts, depots or manual accounts, unless you share an account, a depot or a manual account with them as described in [Sharing](#sharing).

There is no sign-in page yet; until the frontend exists, use the API through your reverse proxy. Create the first admin right after the first start. The username takes 3 to 64 characters from lower-case letters, digits, `.`, `_` and `-`, and the password 12 to 256 characters. Replace the address with your `FINANCE_TRACKER_PUBLIC_URL`; without a public URL, use `http://localhost:8080` on the server itself. Run the commands in bash or zsh; the password prompt is hidden. Every request other than `GET` needs the `Content-Type` and `Origin` headers shown here, and the cookie jar keeps the session cookie between requests:

```bash
URL=https://finance.example.internal
JAR="$(mktemp)"
printf 'Password: ' && read -rs PASSWORD && echo
PASSWORD="$PASSWORD" jq -n '{username: "admin", password: env.PASSWORD}' | curl -fsS -c "$JAR" -H 'Content-Type: application/json' -H "Origin: $URL" --data-binary @- "$URL/api/setup"
curl -fsS -b "$JAR" "$URL/api/accounts"
```

To sign in again later, for example after the session has ended, post the same body to `/api/auth/login`, then use the API with the cookie jar. Remove the password and the jar when you are done:

```bash
PASSWORD="$PASSWORD" jq -n '{username: "admin", password: env.PASSWORD}' | curl -fsS -c "$JAR" -b "$JAR" -H 'Content-Type: application/json' -H "Origin: $URL" --data-binary @- "$URL/api/auth/login"
curl -fsS -b "$JAR" "$URL/api/accounts"
unset PASSWORD
rm "$JAR"
```

The setup works only while no user exists, and it makes the new admin the owner of every account, depot and bank login that the live check saved before. Sign-in uses the `ft_session` cookie. A session ends after 7 days without use and at the latest after 30 days. After 5 failed sign-ins for one username from one address within 15 minutes, further attempts for that username from that address wait until the 15 minutes have passed.

Registration starts switched off. An admin switches it on or off with `PUT /api/admin/settings`. While it is on, anyone who can reach the app can create a local user with `POST /api/auth/register`, and a sign-in through OIDC creates a user for an unknown identity. While it is off, only existing users can sign in.

For sign-in through an OpenID Connect provider, register the app with the provider using the redirect URI `<FINANCE_TRACKER_PUBLIC_URL>/api/auth/oidc/callback`, for example `https://finance.example.internal/api/auth/oidc/callback`. Then an admin saves the issuer URL, client ID, client secret and button label with `PUT /api/admin/settings`. The server saves them only after it has read the provider's discovery document. OIDC needs `FINANCE_TRACKER_PUBLIC_URL`. An existing user links their provider identity while signed in with `POST /api/auth/oidc/link`. The app never links an identity to a user by email address.

Admins can:

- make another user an admin or take that role away;
- disable and enable users; disabling ends their sessions;
- reset a user's password: the answer shows a temporary password once, and the user must change it at the next sign-in;
- delete a user together with every bank login they hold and every account, depot and manual account they own. An account that another user co-owns stays with that user, as described in [Sharing](#sharing). This is refused while a live check or a run uses one of these logins.

At least one enabled admin always remains, and admins cannot disable or delete themselves.

### API

All routes answer with JSON under `/api/`, except `GET /api/profile/photo`, which answers the image itself, and `GET /api/export/bookings`, which answers a CSV file. Every request other than `GET` must send `Content-Type: application/json` and an `Origin` header equal to `FINANCE_TRACKER_PUBLIC_URL`. Without a public URL, the `Host` header of such a request must be `localhost:<port>` or `127.0.0.1:<port>`, and the `Origin` must be `http://` followed by that same `Host`, for example `http://localhost:8080`. This also holds for writes without a body: `POST /api/auth/logout`, `POST /api/auth/oidc/link`, `DELETE /api/auth/oidc/link`, the admin routes that disable, enable, reset the password of and delete a user, `POST /api/bank-logins/:id/listing`, `POST /api/bank-logins/:id/sync`, `POST /api/bank-logins/:id/recover`, `POST /api/bank-logins/:id/web-sign-in`, `DELETE /api/bank-logins/:id`, `DELETE /api/categories/:id`, `DELETE /api/manual-banks/:id`, `DELETE /api/manual-accounts/:id`, `DELETE /api/manual-accounts/:id/entries/:day`, `DELETE /api/accounts/:id/shares/:userId`, `DELETE /api/depots/:id/shares/:userId`, `DELETE /api/manual-accounts/:id/shares/:userId`, `DELETE /api/profile/photo`, `DELETE /api/preferences/views/:page`, `DELETE /api/accounts/:id` and `DELETE /api/depots/:id`. Amounts are strings of minor units with a currency, for example `"amountMinor": "-1234", "currency": "EUR"`, and dates use the form `YYYY-MM-DD`. An item that does not exist, an item you have no access to and a change to an item you only view all answer `notFound`. When a query parameter appears more than once, the API uses its first value, so the array types that the OpenAPI description and the typed client allow for query parameters carry no meaning.

These routes need no session:

- `GET /api/health` answers `{ "ok": true }`.
- `GET /api/setup` says whether the first admin is still missing; `POST /api/setup` creates the first admin and signs in. Body: `{ "username", "password", "displayName"? }`.
- `GET /api/auth/options` says whether registration and OIDC are available.
- `POST /api/auth/login` signs in with `{ "username", "password" }`. `POST /api/auth/register` creates a local user and signs in with `{ "username", "password", "displayName"? }`.
- `GET /api/auth/oidc/start` and `GET /api/auth/oidc/callback` sign in through the OIDC provider.

These routes need a session:

- `POST /api/auth/logout`, `GET /api/auth/me` and `POST /api/auth/password` sign out, show the signed-in user and change the password. The password change takes `{ "current"?, "next" }`, where `current` is the present password. It is not needed for a user without a password or after an admin reset the password. `GET /api/auth/me` answers `{ "user", "hasPhoto", "preferences" }`: `hasPhoto` says whether you uploaded a profile photo, and `preferences` holds all seven preferences, stored or default: `locale` (`en-DE` by default, `en-GB`, `en-US` or `de-DE`), `weekStart` (`monday` or `sunday`), `theme` (`system`, `light` or `dark`), `colourScheme` (`mono`, `kanagawa`, `catppuccin`, `nord`, `gruvbox`, `rose-pine` or `petrol`), `startPage` (`dashboard`, `categories` or `forecast`), `hideAmounts` and `compactTables` (both `false` by default). It still answers while you must change a temporary password. Every `user` in an answer also shows `passwordChangedAt`, the time of the last password change, or `null` when it is unknown.
- `PATCH /api/profile` changes your display name with `{ "displayName" }` under the rules of registration and answers `{ "user" }`. `PUT /api/profile/photo` saves your profile photo with `{ "contentType", "data" }`: `contentType` is `image/png` or `image/jpeg` and must match the image, and `data` is the image as standard base64 with padding, without a `data:` prefix, line breaks or spaces. The image holds 1 to 2,097,152 bytes and is stored as uploaded, metadata included; the whole request body may hold up to 3 MiB instead of the usual 64 KiB. `GET /api/profile/photo` answers your photo with its content type and `Content-Disposition: inline`, or `notFound`. `DELETE /api/profile/photo` removes it and needs no body. Both writes of the photo answer `204` without a body, the delete also when there was no photo. Nobody can read another user's photo.
- `PATCH /api/preferences` changes one or more of the seven preferences listed under `GET /api/auth/me`, for example `{ "theme": "dark" }`, and answers `{ "preferences" }` with all seven; fields you leave out keep their values. `GET /api/preferences/views/:page` answers `{ "options" }`, the saved view options of `dashboard` or `categories` with each field that is missing or no longer valid at its default; any other page answers `notFound`. `PUT /api/preferences/views/:page` replaces them with the whole object and answers it as saved. For `dashboard` that is `panelOpen`, `showProjection`, `compareLastMonth`, `shadeWeekends`, `countInvestments` and `subtractCreditCards` (all `true` by default), `history` (`6m`, `12m` by default, `24m` or `all`, which means 36 months), `sections` with `recentTransactions` and `comingUp` (both `true`), and `trendAccounts`: `null` by default for the owned checking accounts, as in `GET /api/cash-balance`, or 1 to 20 IDs of accounts you can see, all in one currency, saved lowercased and once each. An account you cannot see answers `notFound`; a read leaves out accounts you can no longer see and answers `null` when none is left. For `categories` it is `panelOpen` and `groupSmallShares` (both `true`) and `includePending` (`false`). `DELETE /api/preferences/views/:page` resets the page to its defaults, needs no body and answers `204`.
- `GET /api/export/bookings` downloads the booked bookings of every account you own or co-own as `finance-tracker-bookings-<YYYY-MM-DD>.csv`, named after today in Europe/Berlin, with `Content-Type: text/csv; charset=utf-8`. Accounts you only view, pending entries and manual accounts are left out. The file is UTF-8 with a byte order mark, separates fields with commas, ends lines with CRLF and quotes every field. Its columns are `account,iban,booking_date,value_date,amount,currency,description,bank_reference,category`: `iban` is the full IBAN, `amount` is a decimal with a point and as many places as the currency has (`-12.34` EUR, `1234` JPY, `1.234` KWD), and `category` is the name of your own category, or empty when you assigned none; another owner's categories never appear. A text field that starts with a tab, a carriage return or a line feed, or whose first non-whitespace character is `=`, `+`, `-`, `@` or their fullwidth forms `＝`, `＋`, `－`, `＠`, gets a leading `'`, so a spreadsheet does not run it as a formula. Without owned accounts the file holds the header row only.
- `POST /api/auth/oidc/link` and `DELETE /api/auth/oidc/link` link and unlink the OIDC identity. They need no body.
- `GET /api/accounts` lists the accounts and depots you can see.
- `GET /api/accounts/:id/bookings`, `GET /api/accounts/:id/pending`, `GET /api/accounts/:id/balances` and `GET /api/accounts/:id/runs` show the bookings, the pending entries, the booked balances and the recent runs of one account.
- `GET /api/depots/:id/statements`, `GET /api/depots/:id/statements/:statementId` and `GET /api/depots/:id/latest` show the saved snapshots of one depot and their holdings.
- `GET /api/bank-logins` lists your bank logins and `GET /api/bank-logins/:id` shows one with its current run, its last run, its online banking sign-in state `webSignIn` and its tracked accounts and depots. `POST /api/bank-logins` adds one with `{ "bank": "ing", "label", "username", "pin" }`; the server stores the username and PIN sealed and never returns them. `PATCH /api/bank-logins/:id` renames it with `{ "label" }`, `PUT /api/bank-logins/:id/credentials` replaces the username and PIN with `{ "username", "pin" }` and lifts an authentication halt, and `DELETE /api/bank-logins/:id` deletes it with its depots and its accounts and their history, except accounts that another user co-owns. [Bank logins and Sync now](#bank-logins-and-sync-now) walks through them.
- `POST /api/bank-logins/:id/listing` and `POST /api/bank-logins/:id/sync` start a background run and answer `202` with the login; poll `GET /api/bank-logins/:id` until `run` is `null`. `POST /api/bank-logins/:id/recover` closes an interrupted run; the login then stays halted until you press Done with `POST /api/bank-logins/:id/web-sign-in` after signing in at ing.de, or save its credentials again with `PUT /api/bank-logins/:id/credentials`. `POST /api/bank-logins/:id/web-sign-in` is Done: it confirms that you signed in to ING online banking, restarts the 90-day timer in `webSignIn` and lifts an authentication halt, and answers `200` with the login. These four need no body.
- `GET /api/bank-logins/:id/listing` shows the accounts and depots of the last listing with `listedAt`, and for each entry its IBAN or depot number, currency, the kind the bank gave, whether the app supports it and whether you already track it, which means that you own an account with that IBAN that a bank login syncs, or own a depot with that number. Before the first listing it answers `{ "listedAt": null, "entries": [] }`. `POST /api/bank-logins/:id/accounts` tracks an account of that listing with `{ "iban", "displayName", "kind"? }` and `POST /api/bank-logins/:id/depots` tracks a depot with `{ "depotNumber", "displayName" }`; both answer `201` with `{ "id" }`. `kind` is `checking`, `savings` or `creditCard`; it is required when the bank gave none, and ING gives none today. A login holds at most 10 accounts and 10 depots. If you own an account with that IBAN and bank code that no bank login syncs any more, tracking attaches that account to the login instead of adding a new one, as described in [Sharing](#sharing). The next sync reads a newly tracked account from 90 days back. Tracking answers `syncRunning` while a live check uses the login.
- `PATCH /api/accounts/:id` renames an account or sets its kind with `{ "displayName"?, "kind"? }`, and `PATCH /api/depots/:id` renames a depot with `{ "displayName"? }`. A new name or kind shows for everyone with access. `DELETE /api/accounts/:id` removes an account for you. While another user co-owns it, only your access and your categories on its bookings go, and if your bank login syncs the account, it is also detached from that login. The last owner's call deletes the account with all of its bookings, balances and runs, for its viewers too. `DELETE /api/depots/:id` stops tracking a depot and deletes its snapshots, for its viewers too. Both deletes need no body. All four answer `204` without a body. The deletes are refused with `runInProgress` while a run of the item's bank login is in progress and with `syncRunning` while a live check uses that login. Only an owner may change or delete an item, so co-owners of an account may; viewers and everyone else, admins included, get `notFound`. In `GET /api/accounts`, every item shows its `displayName` (the internal key until you name it), its `role` (`owner` or `viewer`), `sharedBy`, `synced` and `loginId`, and every account also its `accountKind`. `sharedBy` is `{ "username", "displayName" }` of the user who shared the item with you, or `null` for an item you track yourself or whose sharer was deleted. `synced` is `false` for an account that no bank login syncs any more and always `true` for a depot. `loginId` is the ID of the bank login that syncs the item, but only when you hold that login; otherwise it is `null`.
- `GET /api/overview` groups your items by bank login: each group shows the login state as in `GET /api/bank-logins/:id` without its `accounts` and `depots` lists, `lastCompleteSync` (the oldest last complete sync among its items, `null` when one of them never synced or the group has no items), `subtotals` per currency and its `items`. An account shows its `balance`, the booked balance the bank gave at its last read (it includes that day's bookings), with `observedAt`, its `monthChange` since the end of last month and `through`; a depot shows its `value` with `statementDate`, `paidIn`, `gain` and `monthChange`. Every item shows its `role` and `sharedBy` as in `GET /api/accounts`. Items you own that no bank login of yours syncs, such as a joint account that another user syncs or an account that no login syncs any more, follow the login groups with one group per bank code: `{ "id": null, "login": null, "bankCode", "lastCompleteSync", "subtotals", "items" }`. They count like any other item you own, so the bank and manual subtotals still add up to the net worth. Items you only view, accounts, depots and manual accounts alike, appear under `shared` in one group per user who shared them, `{ "sharedBy", "items" }`, ordered by username with `"sharedBy": null` (a deleted sharer) last. They never count. `netWorth` gives per currency the `total`, `changeSinceMonthEnd` and the `split` into `cash`, `savings`, `investments`, `liabilities` and `other`, plus `missing` (counted items without a current figure) and `changeMissing` (counted items without a figure now or at the last month end, or a depot not read since then). Query: `investments` and `liabilities`, each `true` (default) or `false`; `false` leaves that bucket out of the totals, the split and the subtotals, and its items stay listed with `counted: false`. A missing figure is `null`, never zero. The manual accounts you own appear under `manual`: one group per manual bank in creation order, banks without accounts included, then, when there are any, one group with `"bank": null` for the accounts under no listed bank. Each group shows `bank` as `{ "id", "name" }`, `lastEntryDay` (the newest entry day in the group, `null` without entries), `subtotals` and its `items`; a manual item shows `accountKind`, its `balance` from its newest entry with that entry's `day`, `paidIn` and `gain` for `securities` only, and `monthChange`, which counts an unchanged balance as zero. Manual accounts count in `netWorth` like your own bank accounts.
- `GET /api/net-worth/history` answers the net worth at the end of each of the last `months` months (1 to 36, default 12), oldest first, and today as the last point: `{ "points": [{ "day", "totals": [{ "currency", "amountMinor" }], "missing" }] }`. A counted item without a figure for a point is listed in `missing`: at a month end, an account outside the days its bank reads cover, a depot whose newest statement from that day or the 6 days before is missing or has no value, or a manual account without an entry on or before that day; today, an account without a current balance, a depot whose newest statement is missing or has no value, or a manual account without entries. It takes `investments` and `liabilities` like the overview.
- `GET /api/cash-balance` answers the summed end-of-day balance of the chosen accounts for each day of `month` (`YYYY-MM`, default the current month) in `days` and of the month before in `previousDays`, plus `current`, the sum of their current balances with the oldest `observedAt` (`null` when any chosen account has no current balance). `accounts` takes 1 to 20 comma-separated account IDs and defaults to your own checking accounts; an ID you cannot read answers `notFound`, and accounts in more than one currency answer `invalidRequest`. A day is `null` when any chosen account has no balance for it; with no account chosen, `currency`, `current` and every day are `null`.
- `GET /api/categories` lists your categories as `{ "categories": [{ "id", "name", "colour", "builtIn" }] }`: the built-in Transfer (`"builtIn": "transfer"`) first, then your own by name. Categories belong to you alone: co-owners of an account sort its bookings separately, and nobody else sees them. `POST /api/categories` adds one with `{ "name", "colour" }` and answers `201` with `{ "id" }`. The name follows the rules of a display name, must differ from your other category names regardless of case, and cannot be `Transfer` or `Uncategorized`; `colour` is a colour slot from 1 to 10. You hold at most 100 categories of your own. `PATCH /api/categories/:id` changes `{ "name"?, "colour"? }`, at least one of the two, and `DELETE /api/categories/:id` deletes the category and returns its bookings to Uncategorized; it needs no body. Both answer `204` without a body. Transfer cannot be changed or deleted.
- `PUT /api/categories/assignments` puts bookings into one of your categories with `{ "bookings": ["<booking ID>", …], "categoryId" }` and answers `204` without a body; `"categoryId": null` returns them to Uncategorized. It takes 1 to 500 booking IDs, each counted even when repeated, of bookings on accounts you own. If one booking or the category is not yours, it answers `notFound` and changes nothing. Pending entries cannot be categorised. In `GET /api/accounts/:id/bookings`, each booking shows your `categoryId`, which is `null` when you gave it none or only view the account. Assignments survive every sync.
- `GET /api/spending` answers what your own accounts spent per category from `from` to `to` (`YYYY-MM-DD`, both required and both included, at most 366 days), placed by booking date: `{ "totals": [{ "currency", "categoryId", "pending", "spentMinor" }] }`. `spentMinor` is the net outflow of a category, so a refund reduces it. `"categoryId": null` is Uncategorized and counts only outgoing bookings. Transfer is left out, and so is a total of zero; totals are per currency and never converted. `GET /api/spending/monthly` takes `from` and `to` as `YYYY-MM` (at most 36 months) and answers `{ "months": [{ "month", "totals" }] }` with every month of the range in order, an empty one with `"totals": []`. Both take `accounts`, 1 to 20 comma-separated IDs of accounts you own; any other ID answers `notFound`, and without `accounts` the totals cover every account you own. Both also take `pending`, `false` (default) or `true`; with `true`, outgoing pending entries are added as Uncategorized totals with `"pending": true`, placed by booking date, else value date.
- `GET /api/manual-accounts` lists your manual banks and the manual accounts you own or view, each in creation order: `{ "banks": [{ "id", "name" }], "accounts": [{ "id", "role", "sharedBy", "bankId", "displayName", "kind", "currency", "latest" }] }`. A manual account holds balances that you enter yourself, for a bank the app cannot read. `role` and `sharedBy` are as in `GET /api/accounts`. `bankId` is `null` for an account under no bank and for an account you only view, and `latest` is the newest entry as `{ "day", "amountMinor", "paidInMinor" }` or `null` before the first one.
- `POST /api/manual-banks` adds a manual bank with `{ "name" }` and answers `201` with `{ "id" }`; the name follows the rules of a display name, and two banks may share a name. `PATCH /api/manual-banks/:id` renames it with `{ "name" }`, and `DELETE /api/manual-banks/:id` deletes it with its accounts and their entries; it needs no body. You hold at most 20 manual banks.
- `POST /api/manual-accounts` adds a manual account with `{ "bankId"?, "displayName", "kind", "currency" }` and answers `201` with `{ "id" }`. `bankId` is the ID of one of your manual banks, or `null` or absent for no bank; `kind` is `checking`, `savings`, `securities`, `creditCard` or `cash`, and `currency` is a code of three capital letters such as `EUR`. `PATCH /api/manual-accounts/:id` renames it or sets its kind with `{ "displayName"?, "kind"? }`, and `DELETE /api/manual-accounts/:id` deletes it with its entries; it needs no body. You own at most 50 manual accounts.
- `GET /api/manual-accounts/:id/entries` lists every entry of a manual account, newest first: `{ "entries": [{ "day", "amountMinor", "paidInMinor" }] }`. `PUT /api/manual-accounts/:id/entries/:day` saves the balance on that day with `{ "amountMinor", "paidInMinor"? }` and replaces an entry of the same day. `DELETE /api/manual-accounts/:id/entries/:day` deletes the entry of that day and needs no body. `amountMinor` is a string of minor units without leading zeros, `+` or `-0`, at most 10^15 in absolute value; `paidInMinor`, the amount you paid in, follows the same rule, must not be negative and is only taken for `securities`. The day must lie between 1900-01-01 and today in Europe/Berlin: `PUT` answers `dayInvalid` for a well-formed `:day` outside that range. A malformed `:id` or `:day` answers `notFound`, and so does `DELETE` for a day outside 1900-01-01 to today or a day without an entry. An account holds at most 2000 entries.
- `PUT /api/manual-banks/:id/balances` saves the balances of several accounts of one manual bank for one day with `{ "day", "entries": [{ "accountId", "amountMinor", "paidInMinor"? }] }`, 1 to 50 entries and each account at most once. It saves all of them or none: an account outside that bank answers `notFound`. All manual writes answer `204` without a body, except the two that add a bank or an account.
- `GET /api/accounts/:id/shares`, `GET /api/depots/:id/shares` and `GET /api/manual-accounts/:id/shares` list everyone with access to an item you own, you included, ordered by `grantedAt`, then username: `{ "shares": [{ "userId", "username", "displayName", "role", "holder", "sharedBy", "grantedAt" }] }`. `holder` is `true` only for the user whose bank login syncs the account; `sharedBy` is `{ "username", "displayName" }` of the user who granted the row, or `null`. `POST /api/accounts/:id/shares`, `POST /api/depots/:id/shares` and `POST /api/manual-accounts/:id/shares` share the item with `{ "username", "role" }` and answer `201` with the new share. `role` is `viewer` or, for an account only, `owner`. `PUT /api/accounts/:id/shares/:userId`, `PUT /api/depots/:id/shares/:userId` and `PUT /api/manual-accounts/:id/shares/:userId` change a role with `{ "role" }`, and `DELETE /api/accounts/:id/shares/:userId`, `DELETE /api/depots/:id/shares/:userId` and `DELETE /api/manual-accounts/:id/shares/:userId` revoke a share and need no body; both answer `204` without a body. A `PUT` with the role the user already has answers `204` and changes nothing. `owner` for a depot or a manual account answers `invalidRequest`. Only an owner of the item may use these routes; anyone else gets `notFound`. A `:userId` without a row on the item answers `notFound`.
- `GET /api/users/lookup` answers `{ "username", "displayName" }` of the enabled user whose username equals the `username` query parameter regardless of case, else `userNotFound`. A missing or empty `username` answers `invalidRequest`.

These routes need an admin session:

- `GET /api/admin/settings` and `PUT /api/admin/settings` show and change the settings in [`config.yaml`](#app-settings-in-configyaml). `GET` answers `registrationOpen`, `oidc` with `clientSecretSet` instead of the secret, `sync` as `{ "enabled", "time" }`, `productId` and the `publicUrl` from `.env`. The change takes `{ "registrationOpen"?, "oidc"?, "sync"?, "productId"? }`. `sync` is `{ "enabled"?, "time"? }` with at least one of the two, `time` as `HH:MM`. `productId` is the FinTS product ID or `null`. `oidc` is `{ "issuer", "clientId", "clientSecret"?, "label" }` or `null` to switch OIDC off. `clientSecret` is required on the first save and whenever the issuer or the client ID changes, and after a change of the [session passphrase](#the-session-passphrase); otherwise, without it, the saved secret is kept. An unknown field or one invalid part answers `invalidRequest` and changes nothing. A saved change answers `204` without a body and applies without a restart.
- `GET /api/admin/users` lists the users.
- `POST /api/admin/users/:id/admin`, `POST /api/admin/users/:id/disable`, `POST /api/admin/users/:id/enable`, `POST /api/admin/users/:id/password-reset` and `DELETE /api/admin/users/:id` carry out the admin actions above. The admin role change takes `{ "admin": true }` or `{ "admin": false }`.

A failure answers `{ "error": "<reason>" }` with one of these fixed reasons:

| Reason | Meaning |
| --- | --- |
| `signInRequired` | The request has no valid session. |
| `adminRequired` | The route is for admins only. |
| `passwordChangeRequired` | The user must change the temporary password first. |
| `originRejected` | The `Origin` header does not match the app's address. |
| `invalidRequest` | The body is not JSON or a field or query parameter is invalid. |
| `notFound` | The route or item does not exist, you have no access to the item, or you only view it and the route needs an owner. |
| `methodNotAllowed` | The route does not take this method. |
| `setupClosed` | The first admin already exists. |
| `registrationClosed` | Registration is switched off. |
| `usernameInvalid` | The username is not 3 to 64 characters from `a-z`, `0-9`, `.`, `_` and `-`. |
| `passwordInvalid` | The password is not 12 to 256 characters long. |
| `usernameTaken` | Another user has this username. |
| `credentialsRejected` | The username or password is wrong. |
| `accountDisabled` | The user is disabled. |
| `tooManyAttempts` | Too many failed sign-ins; wait 15 minutes. |
| `currentPasswordRejected` | The current password is wrong. |
| `displayNameInvalid` | The display name is empty or longer than 100 characters, or the name of an account or depot holds control characters. |
| `lastAdmin` | The action would leave no enabled admin. |
| `selfAction` | Admins cannot disable or delete themselves, and nobody can share an item with themselves or change or revoke their own share. |
| `syncRunning` | A live check or a run is using the bank login, or one of the bank logins of the user being deleted, or another change is using the same account. |
| `oidcNotConfigured` | OIDC sign-in is not set up. |
| `oidcDiscoveryFailed` | The provider's discovery document could not be read; nothing was saved. |
| `oidcFlowInvalid` | The OIDC sign-in expired, was already used or started in another browser. |
| `oidcRejected` | The provider's answer failed the checks. |
| `publicUrlMissing` | OIDC needs `FINANCE_TRACKER_PUBLIC_URL`. |
| `identityInUse` | This provider identity is linked to another user. |
| `lastSignInMethod` | The user has no password, so the identity cannot be unlinked. |
| `credentialsInvalid` | The bank username or PIN is empty, too long or holds characters the bank does not accept. |
| `labelInvalid` | The bank login name is empty, longer than 100 characters or holds control characters. |
| `loginDuplicate` | You already stored this bank username in another bank login. |
| `runInProgress` | A run or another change of this bank login is in progress. |
| `bankUnsupported` | The bank is not supported; only `ing` is. |
| `recoveryFailed` | The interrupted run could not be closed, for example because the stored data of the login does not fit together; the run stays interrupted. |
| `notInListing` | The last listing of this bank login has no account with this IBAN or no depot with this number. |
| `entryUnsupported` | The app cannot read this account or depot, or the bank gave no currency for it. |
| `trackLimitReached` | This bank login already tracks 10 accounts or 10 depots. |
| `alreadyTracked` | You already own an account with this IBAN that a bank login syncs, or a depot with this number. |
| `kindRequired` | The bank gave no account kind; send `kind`. |
| `kindInvalid` | For a bank account the kind is not `checking`, `savings` or `creditCard`; for a manual account not `checking`, `savings`, `securities`, `creditCard` or `cash`. |
| `categoryNameInvalid` | The category name is empty, longer than 100 characters or holds control characters. |
| `categoryNameTaken` | You already have a category with this name, regardless of case, or the name is `Transfer` or `Uncategorized`. |
| `colourInvalid` | The colour is not a whole number from 1 to 10. |
| `categoryBuiltIn` | The built-in Transfer category cannot be renamed, recoloured or deleted. |
| `categoryLimitReached` | You already have 100 categories of your own. |
| `nameInvalid` | The manual bank name is empty, longer than 100 characters or holds control characters. |
| `currencyInvalid` | The currency is not a code of three capital letters. |
| `amountInvalid` | An amount is not a string of minor units in canonical form or exceeds 10^15 in absolute value, a paid-in amount is negative, or a paid-in amount was sent for an account that is not `securities`. |
| `dayInvalid` | The `day` in a request body, the day of `PUT /api/manual-banks/:id/balances`, is missing, not a date, after today in Europe/Berlin or before 1900-01-01, or the well-formed `:day` of `PUT /api/manual-accounts/:id/entries/:day` lies after today or before 1900-01-01. A malformed `:day` in a path answers `notFound`. |
| `manualLimitReached` | You already have 20 manual banks or 50 manual accounts, or the account already holds 2000 entries. |
| `userNotFound` | No enabled user has this username. |
| `alreadyShared` | The user already has access to this item; change the role instead. |
| `ibanTracked` | The user already owns another account with this IBAN, so they cannot become an owner of this one. |
| `holderAccess` | The share of the user whose bank login syncs the account cannot be changed or revoked. |
| `shareLimitReached` | The item already has 20 users with access, owners included. |
| `settingsWriteFailed` | The server could not save `config.yaml`. Nothing changed. |
| `photoInvalid` | The photo is not valid standard base64, is empty, is not a PNG or JPEG, or its `contentType` does not match the image. |
| `photoTooLarge` | The decoded photo is larger than 2 MiB (2,097,152 bytes). |
| `preferencesInvalid` | The preference change is empty, names an unknown preference, or holds a value outside its list or a switch that is not `true` or `false`. |
| `viewOptionsInvalid` | The view options miss a field, hold an unknown field or a value of the wrong kind, or the chosen `trendAccounts` have more than one currency. |
| `internalError` | The server failed unexpectedly. |

The API runs on Hono. Every response carries browser security headers: `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `X-Frame-Options: DENY`, `Strict-Transport-Security: max-age=15552000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Cross-Origin-Resource-Policy` and `Cross-Origin-Opener-Policy` set to `same-origin`. Browsers ignore the `Strict-Transport-Security` header over plain `http://localhost`. Every response also carries `Cache-Control: no-store`. Each response also carries an `X-Request-Id` header with a fresh UUID. The only exception is the last-resort `{ "error": "internalError" }` answer that Bun sends when an error escapes the Hono app; it has no request ID. The server never takes over a request ID that the client sends.

The server writes one access log line per request to standard output. The line holds the method, the route pattern, the status, the duration and the request ID, for example `GET /api/accounts/:id/bookings 200 12ms 0b6e1c2a-5d4f-4e3a-9c8b-7a6f5e4d3c2b`. A request that matches no route logs the pattern `-`. If a log line cannot be written, the response stays the same and standard error gets `Access log write failed: <request ID>`. The log never contains the real path, query values, headers, cookies or bodies. An unexpected error also writes `Request failed: <method> <route pattern> <request ID>` to standard error, so the request ID leads you to the matching access log line.

The OpenAPI 3.1 description of the API is in `backend/openapi/openapi.json`. It is generated from the same zod schemas that the server uses to check requests; the server itself does not serve it. After you change a route, run `bun run --no-env-file openapi:generate` from `backend/` in the development shell and commit the new file; a test fails while the committed file differs from a fresh generation. A TypeScript client uses Hono's typed client `hc<AppType>` from `hono/client`, with `AppType` exported by `backend/src/http/api.ts`. Clients in other languages, such as Kotlin for the planned Android app, can be generated from the OpenAPI file. The typed client knows only the failures that a route's handler returns itself. Failures from the shared checks that run before the handler, such as the session, admin, `Origin`, content type, body size and parameter checks, are in the OpenAPI file but not in the client's response types, so treat any `{ "error": "<reason>" }` body as a possible answer.

The typed client sets `Content-Type: application/json` only for calls with a `json` body. For a write without a body, pass the header through the `headers` option:

```ts
import { hc } from 'hono/client';
import type { AppType } from './backend/src/http/api';

const client = hc<AppType>('https://money.example.org');
const id = '<user ID from GET /api/admin/users>';
const jsonType = { headers: { 'Content-Type': 'application/json' } };
await client.api.auth.logout.$post(undefined, jsonType);
await client.api.admin.users[':id'].disable.$post({ param: { id } }, jsonType);
```

#### Bank logins and Sync now

A bank login holds your ING username and PIN so that the server can read your accounts when you ask. Only you can see, use or change your bank logins; admins cannot. The commands below continue the bash session from [Users and sign-in](#users-and-sign-in), with `URL` and `JAR` set. Both prompts are hidden:

```bash
printf 'ING username: ' && read -rs ING_USER && echo
printf 'ING PIN: ' && read -rs ING_PIN && echo
ING_USER="$ING_USER" ING_PIN="$ING_PIN" jq -n '{bank: "ing", label: "ING", username: env.ING_USER, pin: env.ING_PIN}' | curl -fsS -b "$JAR" -H 'Content-Type: application/json' -H "Origin: $URL" --data-binary @- "$URL/api/bank-logins"
unset ING_USER ING_PIN
```

The answer is the new login. Keep its `id`, for example as `LOGIN=<id>`. Saving checks only the form of the username and PIN and never contacts ING. The server encrypts both with `FINANCE_TRACKER_SESSION_KEY`, bound to this login, and no answer, log line or error ever contains them; the login shows only whether they are `stored`, `missing` or `unreadable`. You cannot store the same ING username in two of your bank logins (`loginDuplicate`), because two logins with one access would log in twice with a wrong PIN.

Next, ask the server to list what ING shows for the login, and track the accounts and depots you want. `POST` starts a run in the background and answers `202` at once; poll `GET /api/bank-logins/:id` every few seconds until `run` is `null`, then read `lastRun`:

```bash
JSON=(-H 'Content-Type: application/json' -H "Origin: $URL")
curl -fsS -b "$JAR" "${JSON[@]}" -X POST "$URL/api/bank-logins/$LOGIN/listing"
curl -fsS -b "$JAR" "$URL/api/bank-logins/$LOGIN"
curl -fsS -b "$JAR" "$URL/api/bank-logins/$LOGIN/listing"
curl -fsS -b "$JAR" "${JSON[@]}" -d '{"iban": "DE…", "displayName": "Giro"}' "$URL/api/bank-logins/$LOGIN/accounts"
```

Replace `DE…` with an IBAN from the listing. Tracking takes only entries of the last listing that the app can read. If the listing shows no `bankKind` for the account, also send `"kind"` with `checking`, `savings` or `creditCard`.

Sync now is `POST /api/bank-logins/:id/sync`, polled the same way. It reads every tracked account of the login, each from its checkpoint day to yesterday, or the last 90 days for an account without a checkpoint, and then every tracked depot. Each account keeps its own checkpoint, as with the live check. When `run` is `null` again, `lastRun.result` is one of these:

| Result | Meaning |
| --- | --- |
| `complete` | Every tracked account and depot was read and saved. |
| `partial` | Some accounts or depots failed for a reason that concerns only them, and the others were saved. `lastResult` and `lastReason` of each account and depot show which; `GET /api/accounts/:id/runs` shows the history of an account. |
| `actionRequired` | ING asked for approval. Nothing was submitted, and the login shows `approvalNeededSince`. |
| `authHalted` | ING refused the login in this run, or the login was already halted, in which case nothing was sent. Either way the login shows `authHalted: true`. |
| `recoveryRequired` | An earlier run of the login was interrupted, so nothing was sent. The login shows `interrupted: true`. |
| `busy` | A live check was using the same login. Try again when it has finished. |
| `failed` | The run stopped for a reason that concerns the whole login, such as a lost connection to ING; `reason` names it. |
| `credentialsMissing` | No username and PIN are stored for the login. Nothing was sent. |
| `credentialsUnreadable` | The stored username and PIN cannot be decrypted, for example after a change of the session passphrase. Nothing was sent; save them again. |
| `bankAccessUnconfigured` | No FinTS product ID is set in `config.yaml`. Nothing was sent. |

`lastRun.reason` is one of the fixed codes from [Sync diagnostics](#sync-diagnostics), or `null`. A listing ends with the same results, except `partial`. A second start while a run of the same login is in progress answers `runInProgress`.

ING requires you to sign in to ING online banking (ing.de or the ING app) at least every 90 days. Otherwise ING refuses the FinTS sign-in; the app treats that refusal like a wrong PIN and halts the login (`authHalted`). ING never asks for a TAN when the app reads. The app cannot see when you sign in at ING, so it counts 90 days from the last time you saved the username and PIN or pressed Done, and shows the result in `webSignIn`: `confirmedAt` is that time, `dueAt` is 90 days later, and `status` is `unknown` (no time recorded), `ok`, `dueSoon` (from 7 days before `dueAt`) or `overdue` (from `dueAt` on). Treat `dueSoon` as the warning: sign in to ING online banking or the ING app once, then press Done with `POST /api/bank-logins/:id/web-sign-in`. Done needs no body; it records the current time, restarts the 90 days, lifts an authentication halt and answers `200` with the login. The stored username and PIN stay as they are, so you never need to enter them again for this. Done answers `runInProgress` while a run of the login is in progress and `syncRunning` while a live check uses the login. After upgrading from a version without the web sign-in timer, a login with stored credentials counts from when it was added; press Done after signing in at ing.de.

If ING ever asks for approval, the run stops with `actionRequired`, nothing is submitted, and the login shows the time in `approvalNeededSince`. The app cannot approve. Log in to ING online banking or the ING app once and confirm what it asks for, then start Sync now again. The next listing or sync that ends with `complete` or `partial` clears `approvalNeededSince`; Done does not clear it.

If ING refuses the login, the run ends with `authHalted` and the server never tries this login again by itself, because ING locks your online access after repeated wrong PINs. The usual causes are a wrong PIN and the 90-day rule above. Sign in to ING online banking at ing.de with the same username and PIN first. If that works, press Done with `POST /api/bank-logins/:id/web-sign-in`. If ING says the PIN is wrong, save the correct username and PIN with `PUT /api/bank-logins/:id/credentials`. Either way the halt is lifted; saving lifts it even with unchanged values, and it also restarts the 90 days. Start Sync now after that. The app cannot tell a wrong PIN from the 90-day lockout, because ING may refuse both alike. So check at ing.de before you press Done: Done after a wrong PIN costs one more failed sign-in at ING.

If the server stops in the middle of a run, for example because the container was killed or the 30-second wait at stop ran out, the login shows `interrupted: true` and every further run ends with `recoveryRequired`. `interrupted` also reads `true` while a live check is reading with the login, and `recover` then answers `syncRunning`; wait until the live check has finished. A run of this server never shows as interrupted while it is in progress. Run `POST /api/bank-logins/:id/recover`. It answers `{ "result": "recovered" }` once it has closed the unfinished run, or `{ "result": "notNeeded" }` if there was nothing to close. The checkpoints from before the run still apply. After `recovered`, the login is halted, like after the live check's `recover`. Before the next run, sign in to ING online banking at ing.de and press Done with `POST /api/bank-logins/:id/web-sign-in`, or save the username and PIN again with `PUT /api/bank-logins/:id/credentials`. It answers `runInProgress` while a run of the login is in progress, `syncRunning` while a live check uses the login, and `recoveryFailed` if the run could not be closed.

Besides Sync now, the server syncs your bank logins by itself once a day at `sync.time` from [`config.yaml`](#app-settings-in-configyaml), by default `06:00` Europe/Berlin time, while `sync.enabled` is `true`. It runs one login after the other, each exactly like Sync now, and each result appears in that login's `lastRun`. It leaves out a login without stored username and PIN, without a tracked account or depot, with `authHalted: true` or `approvalNeededSince`, a login of the live check that no user holds, and a login held by a disabled user. So a halted login stays untouched until you press Done or save the username and PIN. A login that shows `interrupted: true`, or whose username and PIN are `unreadable`, never reaches ING either: it is left out, or its run ends at once with `recoveryRequired` or `credentialsUnreadable`. It also leaves out a login whose run is still in progress, and a login whose `webSignIn.status` is `overdue`, because ING would probably refuse that sign-in and halt the login. Sync now still runs an overdue login when you start it.

On the day the clocks go forward, a time inside the skipped hour runs at 03:00; on the day they go back, a repeated time runs once. A pass missed while the server was stopped does not run when the server starts again; the next pass runs at the next scheduled time. Each account is read from its checkpoint, so that pass also reads the missed days. After each pass, the server prints one line with counts only, such as `Scheduled sync: 1 started, 0 skipped.`, which `docker compose logs app` shows. `skipped` counts the logins whose web sign-in is overdue and those busy with another run or change when the pass reached them. If the server cannot read its bank logins from the database, it prints `Scheduled sync failed.` and tries again at the next scheduled time. When the server stops during a pass, it starts no further login. To turn the scheduled sync off, set `sync.enabled` to `false` with `PUT /api/admin/settings`; runs then start only on request. A change of `sync.enabled` or `sync.time` applies at once: the server drops the planned pass and plans the next one at the new time. That can be later on the same day, even if a pass already ran that day. A pass that is running when you change the settings finishes first.

`DELETE /api/bank-logins/:id` deletes the login, its username and PIN, its last listing, every depot tracked under it and every account tracked under it that no other user co-owns, with all their bookings, balances, runs and snapshots. An account that another user co-owns stays with that user, with its history but without a bank login, as described in [Sharing](#sharing). This cannot be undone, so make a [backup](#backups) first if you might need the history. It answers `runInProgress` while a run of the login is in progress and `syncRunning` while a live check uses it. To stop tracking a single account or depot instead, use `DELETE /api/accounts/:id` or `DELETE /api/depots/:id`.

The bank login of the live check also appears in `GET /api/bank-logins` for the user who holds it. It is labelled `ING` and shows `credentials: "missing"`, because the live check never stores your PIN, and it lists the accounts and depots that the live check saved. Sync now on it ends with `credentialsMissing` until you store the username and PIN with `PUT /api/bank-logins/:id/credentials`. After that, Sync now reads the same accounts and depots and continues their history from their checkpoints. Store the username and PIN on this existing `ING` login; do not add a second bank login for the same ING access, because the duplicate check cannot see the live check's username, and the two logins would then log in in parallel. The live check keeps working next to it; while one of them is reading, the other ends with `busy`.

Known limits:

- The API path has not run against ING yet, only against the simulated bank. The first live listing or sync may stop with `actionRequired` if ING treats the server like a new device. Approve as described above and start again.
- An account or depot first tracked through the API cannot be added to the live check's `.env`; keep it in one path. The API gives it its own internal name, and the live check refuses the same IBAN or depot number on that login under another name with `accountKeyMismatch`.
- Only ING is supported, and the step that opens the bank connection for a listing or sync is still specific to ING. It becomes bank-neutral when a second bank is added.
- At most one run per login runs at a time, whether you started it or the scheduled sync did.
- Run one API server per database and per `config` volume. Runs and changes of a login, and changes of `config.yaml`, are kept apart only inside that process; a second server would overwrite the settings changes of the first.
- If another user tracks the same IBAN, that user gets a separate account with its own history. To keep one account with one history for both of you, make that user a co-owner before they track it, as described in [Sharing](#sharing).

#### Sharing

You can share an account, a depot or a manual account that you own with another enabled user of the app. A share gives that user one of two roles:

- `viewer` lets them read the item: the bookings, pending entries, balances and runs of an account, the snapshots of a depot, or the entries of a manual account. They cannot rename, categorise, share or delete it; those requests answer `notFound`. A viewed item never counts in their net worth or spending.
- `owner` makes them a co-owner, which turns an account into a joint account. Only accounts take this role. A co-owner reads, renames, categorises, shares and removes the account like you do, and it counts in their net worth and spending like an account they track themselves. Categories stay per user: each co-owner sorts the bookings separately.

Every owner of an item can list its shares and grant, change and revoke them with the routes under `/:id/shares` in the [API](#api). The body names the other user by username, regardless of case. To check whom you are about to share with, `GET /api/users/lookup` shows that user's display name. Nobody can share an item with themselves, or change or revoke their own share (`selfAction`). Nobody can change or revoke the share of the holder, the user whose bank login syncs the account (`holderAccess`). Apart from that, a co-owner can also demote or revoke another co-owner. A viewer cannot leave a share; an owner has to revoke it. An item holds at most 20 users with access, owners included (`shareLimitReached`). A user who already has access answers `alreadyShared`; change their role with `PUT` instead. You cannot make a user a co-owner while they own another account with the same IBAN, for example one their own bank login tracks (`ibanTracked`). You can still give them a viewer share; they then see that IBAN twice, and only their own account counts. When a co-owner is demoted to viewer or revoked, their categories on that account's bookings are deleted. Every change applies from the user's next request on.

A shared item appears for the recipient in `GET /api/accounts`, `GET /api/manual-accounts` and `GET /api/overview` with its `role` and `sharedBy`. Recipients never see the bank login that syncs a shared account, co-owners included: `loginId` is `null` for them, the bank login routes answer `notFound`, and they can neither see its username, PIN or state nor start, recover or confirm its runs. A viewer of a manual account sees none of the owner's manual banks: `bankId` is `null`, and `banks` lists only the viewer's own.

When the holder removes a joint account with `DELETE /api/accounts/:id`, deletes the bank login that syncs it, or is deleted by an admin, the account stays with the other co-owners. It keeps its bookings, balances, checkpoint and their categories, but it is detached: no bank login syncs it, no run reads it, its `synced` is `false`, and an unfinished run of it is closed as interrupted. A co-owner who removes the account only loses their own access and their categories on its bookings. The account is deleted with its history only when its last owner removes it, deletes its bank login or is deleted; viewers do not keep it. Deleting a user also deletes every detached account that user was the last owner of. Depots and manual accounts have one owner, so deleting them, their bank login or their owner deletes them for their viewers too. A share whose sharer was deleted stays, with `sharedBy: null`.

To sync a detached account again, list your own bank login at the same bank and track the account's IBAN with `POST /api/bank-logins/:id/accounts`. If you own a detached account with that IBAN and bank code, tracking attaches it to your login instead of adding a new account. The answer carries that account's `id`; its name, kind, history and checkpoint stay, and the `displayName` and `kind` of the request are ignored. If you own several, the oldest one is attached. It counts toward the 10 accounts of the login, and the next sync continues from its checkpoint. While a bank login syncs an account you own with that IBAN, for example a joint account that another co-owner syncs, the listing shows the entry as tracked and tracking answers `alreadyTracked`.

Known limits:

- Any signed-in user can find out whether a username exists, with `GET /api/users/lookup`.
- A detached account is attached again only when you track it; a listing alone does not do that.
- A sync reads at most 90 days back. If an account stays detached for longer, its history keeps a gap. The app records which days the bank reads covered and counts back only through days without a gap, so the net worth history lists the account as missing for month ends in or before the gap rather than giving a wrong figure.
- The live check takes its accounts from `.env` and requires each one on the live check's bank login. If an account configured there was detached or attached to another login, the live check refuses it with `accountKeyMismatch` until you remove it from `FINANCE_TRACKER_ACCOUNTS`.
- Like other changes of a bank login, removing a joint account is kept apart from runs of its login only inside one server process, so run one API server per database.

### Live check on your own machine

The live check has six commands: `read`, `accounts`, `depot`, `import`, `reset-auth` and `recover`. Its messages name only the command. With Docker, run a command inside the running app container as `docker compose exec -it app live-check <command>`. While the server is stopped, run it in a one-off container as `docker compose run --rm -it --entrypoint live-check app <command>`. In the development shell, run it from `backend/` as `bun run live-check <command>`; it reads the same variables from your environment as Docker reads from `.env`, and the product ID from the file named by `FINANCE_TRACKER_CONFIG_FILE`.

The live check reads one closed period from every configured ING account with one login and saves the bookings and the booked balance of each account to the database. Run it by hand in a terminal on your own machine. `read`, `accounts` and `depot` ask for your ING username and PIN at hidden prompts, so they need an interactive terminal: always pass `-it` to `docker compose exec` or `docker compose run`. They refuse to read from pipes, files or CI, or whenever the `CI` variable is set. `import`, `reset-auth` and `recover` never prompt or contact ING. CI never runs `read`, `accounts` or `depot`; it only imports a synthetic file.

Each bank login, and every account and depot read with it, belongs to one user of the app. Before the first admin exists, the live check saves data without an owner, and the [setup](#users-and-sign-in) gives it to the first admin. Once users exist, every command needs `--owner=USERNAME` while the bank login has no owner, for example on a new database where the setup ran before the first live check. The flag names the user who becomes the owner, for example `docker compose exec -it app live-check accounts --owner=alice`. Without it, the command stops before it saves anything and prints `This bank login has no owner yet. Run the command again with --owner=<username> to make that user its owner.` If the user does not exist or is disabled, or no user exists yet, it prints `--owner must name an existing, enabled user. Nothing was saved.` Once the login has an owner, the flag is ignored; it never moves a login to another user.

The first `read` or `accounts` after upgrading from a version that kept the FinTS session per account logs in as a new installation, and ING registers it as a new device once. That upgrade discards the saved FinTS session because sessions are now kept per login, not per account. It keeps your bookings, balances, checkpoints and any login halt.

`accounts` logs in and lists the accounts that ING shows for your login, without reading bookings or balances. It needs the FinTS product ID in [`config.yaml`](#app-settings-in-configyaml); configured accounts are optional. It prints one line per account in ING's order, for example:

```text
account 1: type=CheckingAccount currency=EUR iban=listed statements=yes balance=yes depot=no supported=yes configured=my-giro
```

`type` is the account category that ING states, or `absent`. `currency` is `EUR`, `other` or `absent`. `iban` is `listed` when ING lists the IBAN with the account, `sepa` when ING returned it on request, and `absent` otherwise. `statements`, `balance` and `depot` say whether ING lists statement, balance and securities orders for the account. `supported` says whether `read` can read it. `configured` is the name from `FINANCE_TRACKER_ACCOUNTS` whose IBAN matches, the name from `FINANCE_TRACKER_DEPOTS` whose depot number matches, or `no`. The lines use only these fixed labels and your own account names: they never show your login, IBAN, account number, account holder, product name or amounts. After the list it prints `Saved the FinTS session.`

`depot` reads the holdings of your ING securities depots (Depot) with the same login and saves each complete read as a snapshot in the database, apart from the bookings. Earlier snapshots stay. It needs `FINANCE_TRACKER_DEPOTS` in `.env`: the depots to read, as `name=depot number` entries separated by commas, for example `my-depot=1234567890`. It takes 1 to 10 entries. Each name is a stable local name for that depot; keep it unchanged once `depot` has used it, and use it for no account in `FINANCE_TRACKER_ACCOUNTS`. The depot number has up to 10 digits; the ING app shows it with your depot. `accounts` marks the entry of a depot with `depot=yes` and, once the depot number in `FINANCE_TRACKER_DEPOTS` matches it, with `configured=` and your depot name, but never shows its number. Run `accounts` after adding the depot to check the number before the first `depot`: your depot name must appear on the line with `type=SecuritiesAccount` and `depot=yes`. `read` and `accounts` work without `FINANCE_TRACKER_DEPOTS`, and `depot` works without configured accounts. Run it as:

```sh
docker compose exec -it app live-check depot
```

It reads the depots in the order of `FINANCE_TRACKER_DEPOTS` and prints one line per depot, starting with its name, for example `my-depot: complete: 4 holdings on 2026-01-30.` with the number of holdings and the date of ING's statement. After the lines it prints `Saved to the database.` if at least one depot was saved. A depot that fails prints its result and reason like `read`, for example `my-depot: incomplete (depotInvalid)`. If one depot fails for a reason that concerns only that depot, such as a depot that ING does not list for your login or a statement that fails the checks, nothing is saved for that depot and the command continues with the next one. If the login is refused, approval is required, or the connection to ING fails, it stops, and every remaining depot prints `not read`. If the login is already halted, busy or waiting for `recover`, `depot` prints one line without depot names and reads nothing. If saving a depot fails, it prints `deliveryFailed` and `Saving that depot failed. Nothing was saved for it.` The command exits successfully only when every depot was saved. It never prints your login, depot number, securities, quantities, prices or amounts. A depot read never moves the checkpoint of an account. If you have no depot, delete the `FINANCE_TRACKER_DEPOTS` line from `.env`. An invalid depot list stops every command, not only `depot`, until you fix it, like an invalid account list.

If a depot ends with `depotInvalid` or `depotIncomplete`, run `depot --diagnose` once, as described in [Sync diagnostics](#sync-diagnostics). Its trace has an `mt535` line for that depot only when the layout check of ING's statement stopped. If the trace has no `mt535` line, the layout was fine and the numbers, dates or currencies did not fit, for example a total that differs from the sum of the holdings, a value in a currency other than euro, or a statement date in the future. Running `--diagnose` again then shows nothing more.

If you used the earlier file-based version, import its `bookings.json` once before your first read in the database, so that the saved bookings keep their IDs. The import sets the checkpoint to the date of the last booking in the file, not to the end of your last read. The earlier FinTS session is not imported: the first read in Docker logs in as a new installation, and ING registers it as a new device. Mount the file read-only into a one-off container and pass its path inside the container:

```sh
FILE="$HOME/.local/state/finance-tracker/ing-live/bookings.json"
COPY="$(mktemp -d)"
install -m 644 "$FILE" "$COPY/bookings.json" && docker compose run --rm -it --entrypoint live-check -v "$COPY/bookings.json:/import/bookings.json:ro" app import --file=/import/bookings.json
rm -r "$COPY"
```

Set `FILE` to the absolute path of your file. The earlier version saved the file readable only by you, so the commands copy it into a new private temporary directory and make the copy readable. The container's own user can then read it on Docker and Podman, while the private directory keeps it from other users of this machine. On hosts with SELinux enforcing, such as Fedora, change `:ro` to `:ro,Z` so the container may read the copy. `install` stops with an error if the path is wrong, before the container starts. `rm -r` removes the copy afterwards. The command prints how many bookings were new and how many were already saved, followed by `Start the next read on or before YYYY-MM-DD.` with the checkpoint date. Start your next `read` with `--from` on or before that date; a later start returns `incomplete` with `windowSkipsCheckpoint`. It refuses a file whose account key is not configured, whose saved account has another IBAN, that has bookings after the saved checkpoint, or that disagrees with bookings already saved, and then imports nothing. Running the same import again adds nothing. The import writes no closing balance, so `GET /api/overview`, `GET /api/net-worth/history` and `GET /api/cash-balance` do not use the file's balance, and days that only the import covers answer `null` there; those figures start with your first read.

Run the first-run safety step with a closed window within the last 90 days, replacing both dates with real ones (`--from` on or before `--to`, both before today). Wait for the `ING username:` prompt and type a dummy username such as `test`. At the `ING PIN:` prompt type a few dummy characters and press Ctrl-C. Do not enter your real PIN until both of these happened: the command printed `Cancelled. Nothing was sent to ING.`, and nothing you typed appeared on screen.

```sh
docker compose exec -it app live-check read --from=YYYY-MM-DD --to=YYYY-MM-DD
```

Then run the same command again and enter both real values. It reads the configured accounts in the order of `FINANCE_TRACKER_ACCOUNTS` and prints one line per account, starting with the account's name, for example `my-giro: complete: 12 bookings from 2026-01-01 to 2026-01-31, 3 new, 2 pending.` After the lines it prints `Saved to the database.` if at least one account completed. If one account fails for a reason that concerns only that account, such as an unsupported account or a statement that does not reconcile, the command continues with the next account; that account's checkpoint stays where it was. If the login is refused, approval is required, or the connection to ING fails, it stops, and every remaining account prints `not read`. If the login is already halted, busy or waiting for `recover`, `read` prints one line without account names and reads nothing. The command exits successfully only when every account completed. It never prints your login, IBAN, amounts or booking text. Compare the saved bookings and the booked balance with online banking.

Pending entries (Vormerkposten) are payments that ING has noted for the account but not yet booked. If ING sends them with the statement, the result line counts them as `pending`. Each complete read replaces the saved pending entries of that account, also when ING sends none. They are saved apart from the bookings, never count toward the bookings or the booked balance, and do not move the checkpoint. `import` leaves saved pending entries untouched.

To check an overlapping read, wait for a new booking and for its booking day to close. Then read a window that overlaps the previous one and ends on or after that day. That account should report 1 new. Run the same window again. Every account should report 0 new.

If ING asks for approval, the command stops without submitting anything. If the login is refused, it halts authentication for the login, which covers every configured account. Check your login in online banking, then run `reset-auth`. Neither `reset-auth` nor `recover` contacts ING.

If an account ends with `pendingInvalid` or `pendingIncomplete`, ING's list of pending entries for that account was damaged or incomplete. Nothing was saved for that account and its checkpoint did not move. Read again later. If it repeats, run the read once with `--diagnose` as described below. For these two reasons the trace shows the exchanges with ING but no `failed stage:` line.

If the banking library itself cannot read ING's list of pending entries, the account ends with `unexpectedError` instead. Nothing is saved for that account, the command stops, and every remaining account prints `not read`. With `--diagnose`, the `failed stage:` line then names an `mt942` label or `camtPending`, as described below.

If a read fails and the reason does not explain why, do not retry right away. A login refusal that the command cannot match to its request can end as `failed (replyUncorrelated)` without halting authentication, so the next run logs in again. First confirm in online banking that your account is not locked and that your username and PIN are correct. Then run the same `read` command once more with `--diagnose` added after the dates. This is a real login attempt. After the usual result lines it prints one trace for the whole run, with one line per exchange with ING and, if a reply-correlation check failed, the name of that check. When the command checks the selected account, it also prints an `account` line: the account type as a category (for example `CheckingAccount`, or `absent` if ING does not state one), `typeRule=ok` or `typeRule=unsupported` for whether this program reads that type of account (a savings account, or an account whose type ING does not state, needs the balance and statement orders listed), whether the IBAN, currency, bank and account number matched, and whether ING lists the balance and statement orders for the account. If the result is `unexpectedError`, the trace ends with a `failed stage:` line, followed by an `mt940` line when ING's statement layout was not accepted, or by an `mt942` line when the layout of its MT942 list of pending entries was not accepted. The `failed stage:` line names the last step the read had started (`synchronization`, `discovery`, `statement` or `balance`) and a fixed label for where the error came from, for example `mt940Frame` when ING's statement layout was not accepted, `library` for the banking library or `reader` for this program. For the list of pending entries that the banking library did not accept, the label is `mt942Frame`, `mt942Statement`, `mt942Field` or `mt942Other` for ING's MT942 layout, or `camtPending` for its camt format. After `mt940Frame` it prints one more line starting with `mt940`, and after `mt942Frame` one starting with `mt942`: the statement and line number in ING's statement data or MT942 pending data where the layout check stopped, the total line count, the rule that failed (for `mt942` this can be `floor`), the kind of that line and of the line before it (a field tag such as `:86:`, or `blank`, `dash`, `dashText`, `colonText`, `text` or `none`) and the kind of line endings. If a text line itself starts like a field tag, that prefix of up to 5 characters can appear, but never values, amounts or other text; a value it cannot confirm is shown as `unknown`. Apart from the check names, the `account` line, the `failed stage:` line and the `mt940` and `mt942` lines, which use only fixed labels, tag-like prefixes and line counts, the trace shows only the message structure and numeric ING codes. It never shows your login, IBAN, account number, amounts, booking text, the amounts or text of pending entries, ING's answer texts or error messages. Use it for one run, not routinely.

### Interrupted runs

`busy` means another live check is using the same login. The authentication halt and the saved FinTS session belong to the login, not to a single account, so they apply to every account read with it. If a `read`, `accounts` or `depot` run stopped without finishing, for example because the container was killed, the next command returns `recoveryRequired` with `interruptedRun` for the whole login, even if only one account was being read. Run `recover`. `Recovered.` means every unfinished run of the login's accounts was closed, the previous checkpoints still apply and authentication is halted for the login. Then run `reset-auth`, which lifts the halt for the login, before the next read. Do not delete rows from the database to force a retry.

`failed (stateUnreadable)` means the saved bookings or checkpoint could not be read. Nothing was changed. If it repeats, restore the database from your latest backup, as described in [Backups](#backups). The next read must start on or before the restored checkpoint, so use a backup from the last 90 days.

### Backups

The bookings, balances and checkpoints exist only in the database, and the app settings only in `config.yaml`. Back up both, and keep a copy of `.env` with them. Back up the database with `pg_dump`. For the PostgreSQL container, these commands save the database and `config.yaml`:

```sh
(umask 077; docker compose exec -T postgres pg_dump -U finance -d finance --format=custom > finance-backup.dump)
(umask 077; docker compose run --rm -T --entrypoint cat app /config/config.yaml > config-backup.yaml)
```

Delete or move an older `finance-backup.dump` first, and an older `config-backup.yaml` too: the shell writes into an existing file without changing its permissions, so only a new file gets the private permissions.

Store both files privately: the dump contains your bookings in plain text, the encrypted FinTS session and the encrypted username and PIN of every bank login added through the API, and `config-backup.yaml` contains the encrypted OIDC client secret. To restore them, stop the server first with `docker compose stop app`, which also ends any running live check, and start it again with `docker compose up -d` afterwards:

```sh
docker compose exec -T postgres pg_restore -U finance -d finance --clean --if-exists < finance-backup.dump
docker compose run --rm -T --entrypoint sh app -c 'cat > /config/config.yaml' < config-backup.yaml
```

For your own PostgreSQL server, run `pg_dump` and `pg_restore` against that server; the two `config.yaml` commands stay the same. A restored database and a restored `config.yaml` need the same `FINANCE_TRACKER_SESSION_KEY` as the installation they came from.

### The session passphrase

`FINANCE_TRACKER_SESSION_KEY` is a passphrase of 20 to 1024 characters that you choose and type into `.env` as plain text. The app uses it exactly as written, including spaces, and counts characters, not bytes. It derives the encryption key from it with Argon2id, which takes a moment and 64 MiB of memory at every start of the server and of a live check command. The derivation uses a fixed salt, so two installations with the same passphrase get the same key. Choose a long passphrase that you use nowhere else: whoever has a copy of the database or of `config.yaml` can try to guess it, and its strength decides how well your stored PINs resist.

The passphrase encrypts the FinTS session that ING assigned to this installation. The server and the live check refuse to start without a valid passphrase. Keep a copy of `.env` with your backups.

The passphrase also encrypts the username and PIN of every bank login added through the API. After a passphrase change they cannot be decrypted: the login shows `credentials: "unreadable"`, Sync now ends with `credentialsUnreadable`, and you save them again with `PUT /api/bank-logins/:id/credentials`.

The passphrase also encrypts the OIDC client secret in `config.yaml`. After a passphrase change, the server can no longer decrypt the saved secret, and OIDC is off until an admin enters the secret again: the sign-in options hide the OIDC button, `GET /api/auth/oidc/start` sends the browser back with `oidcNotConfigured`, and `POST /api/auth/oidc/link` answers `oidcNotConfigured`. `GET /api/admin/settings` then shows the client secret as not set (`"clientSecretSet": false`). To switch OIDC back on, an admin saves the OIDC settings with `PUT /api/admin/settings` including `clientSecret`; a save without it answers `invalidRequest` and changes nothing.

If the passphrase is lost or changed after a read, the stored session can no longer be decrypted. `read`, `accounts` and `import` then end with `failed (sessionUnreadable)`. Your bookings, balances and checkpoint are not encrypted and stay intact. First try to put the previous passphrase back into `.env`, for example from the copy you keep with your backups. If the previous passphrase cannot be restored, put a new passphrase into `.env` and run `reset-auth`, then try again. Here, `reset-auth` clears the stored session and any login halt, and nothing else. When the session can be decrypted and no login halt is set, it changes nothing. The next read logs in as a new installation, and ING registers it as a new device.

`failed (sessionFormatUnknown)` means a newer version of the app saved the session or the stored session is damaged. Plain `reset-auth` refuses to discard it. Update the app first. If it is already current, run `reset-auth --discard-session`. It discards any stored session and any login halt, and keeps your bookings, balances and checkpoint. The next read logs in as a new installation, and ING registers it as a new device.

### Sync diagnostics

Every non-complete reader result and every sync failure carries a fixed `reason` code. `busy` has no reason, and `authHalted` has one only if the current run caused the halt. Log `kind` and `reason` rather than entire results, which may contain banking data.

`depot --diagnose` prints the same trace as `read --diagnose` after the result lines. It adds an `mt535` line only when the layout check of ING's securities statement (MT535) stopped, which ends that depot with `depotInvalid` or `depotIncomplete`. The line follows that depot's exchanges with ING, so with several depots it can stand in the middle of the trace, once for each depot whose layout check stopped. A depot that ends with one of these reasons for another cause, such as a total that does not add up, a value in a currency other than euro or a statement date in the future, gets no `mt535` line. The line has this form:
`mt535 line=<n> of=<n> expected=<rule> kind=<line kind> previous=<line kind> endings=<endings>`
It names the line number where the check stopped, the total line count, the rule that failed (`genl`, `sequence`, `page`, `safekeeping`, `date`, `holding`, `quantity`, `price`, `value`, `total`, `text` or `end`), the kind of that line and of the line before it (a field tag such as `:16S:`, or `blank`, `dash`, `dashText`, `colonText`, `text` or `none`) and the kind of line endings (`crlf`, `lf`, `cr`, `mixed` or `none`). If a text line itself starts like a field tag, that prefix of up to 5 characters can appear as its kind, but never values or other text; a value it cannot confirm is shown as `unknown`. It discloses only these line numbers, fixed labels and tag-like prefixes: never your depot number, securities, ISINs, quantities, prices, amounts or ING's statement text.

| Area | Reasons |
| --- | --- |
| Inputs and checkpoint | `invalidProfile`, `invalidWindow`, `invalidSession`, `windowSkipsCheckpoint`, `accountKeyMismatch` |
| Transport and FinTS dialogue | `transportFailed`, `replyMalformed`, `replyUncorrelated`, `unexpectedBankAnswer`, `tooManyExchanges` |
| Authentication | `approvalRequired`, `loginRejected`, `initializationRefused`, `loginReplyUnreadable` |
| Account and orders | `accountNotFound`, `accountNotSupported`, `ordersUnavailable`, `lookbackExceeded` |
| Statements and bookings | `statementAccountMismatch`, `statementSequenceBroken`, `statementUnbalanced`, `statementEndNotCovered`, `bookingInvalid`, `bookingOutsideWindow` |
| Pending entries with an invalid date, amount, currency or reference, or a missing part | `pendingInvalid` |
| Pending entries, incomplete (for example small amounts hidden) | `pendingIncomplete` |
| Securities depot answer invalid (format, date, number or currency) | `depotInvalid` |
| Securities depot answer incomplete (pages or total do not add up) | `depotIncomplete` |
| Booked balance | `balanceInvalid`, `balanceBeforeWindowEnd` |
| Sync and delivery | `readResultInvalid`, `readerThrew`, `committedBookingMissing`, `referenceReused`, `deliveryFailed`, `unexpectedError` |
| Import | `importInvalid`, `importConflict`, `importRejected` |
| State and recovery | `stateUnreadable`, `stateWriteFailed`, `sessionUnreadable`, `sessionFormatUnknown`, `interruptedRun`, `recoveryAcknowledgementRequired` |

## Architecture

The Bun backend reads account data through `lib-fints`. Its opt-in ING transport and offline simulator feed the same sync code, which reconciles overlapping reads and tracks the last complete checkpoint. Bookings, balances and sync state live in PostgreSQL, accessed through Drizzle ORM; the SQL migrations in `backend/drizzle` run on every start. Docker Compose runs the API server, with the live check beside it, in one container and PostgreSQL in another, unless you use your own server. The settings that an admin changes live in `config.yaml` on a volume of the app container. A mobile-first TanStack Start frontend will join the API in that container. A separate Python ML component is an option, not a plan yet.

### Tech stack

| Part | Used now | Planned |
| --- | --- | --- |
| Runtime and language | Bun, TypeScript (strict) | |
| HTTP API | Hono with zod validation | |
| Sign-in | Local accounts with argon2id (`Bun.password`), OIDC through `oauth4webapi`, sessions in PostgreSQL | |
| Banking | `lib-fints` with a local patch, FinTS/HBCI read access to ING | Further banks through the same connector |
| Database | PostgreSQL 18, Drizzle ORM and generated SQL migrations | |
| Frontend | | TanStack Start, React, Tailwind CSS v4, shadcn/ui, typed API client (`hono/client`) |
| Tooling | Biome (format and lint), `bun test`, Nix flake with direnv | |
| Packaging and CI | Docker and rootless Podman with Compose, GitHub Actions | |
| Machine learning | | Separate Python service, not decided |

## License

[Unlicense](UNLICENSE) for planner code. The [local `lib-fints` patch](backend/patches/lib-fints@1.5.3.patch) modifies Robert Weber’s `lib-fints` 1.5.3 and retains its [LGPL-2.1-or-later license](backend/patches/COPYING.lib-fints). Bun applies the patch on install: it requires an injected transport, keeps wire data out of error output, and preserves exact booking amounts. Other third-party dependencies retain their own licenses.
