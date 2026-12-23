# Deployment

This guide is for the person who runs Fylgja with Docker or Podman. The settings that an admin changes in the running app are in [App settings in config.yaml](configuration.md).

- **Steps:** [first start](#first-start), [database password](#change-the-database-password), [updates and other images](#images), [own PostgreSQL server](#own-postgresql-server), [another host port](#another-host-port), [another user](#run-as-another-user), [reverse proxy](#reverse-proxy), [backups](#backups), [check automatic categories](#check-automatic-categories-on-your-own-data) and [the cash forecast](#check-the-cash-forecast-on-your-own-data) on your own data, [a lost passphrase](#if-the-passphrase-is-lost-or-changed).
- **Reference:** [settings in .env](#settings-in-env), [start and stop](#start-and-stop), [containers and volumes](#containers-and-volumes).
- **Background:** [the session passphrase](#the-session-passphrase).

## First start

You need one of these:

- Docker with Compose 2.20 or later.
- Rootless Podman with `podman compose`, which must use Docker Compose 2.20 or later as its provider. Enable its API socket once with `systemctl --user enable --now podman.socket`. In every command below, replace `docker` with `podman`.

Run all commands from the repository root.

1. Create your private settings file from the template. Git ignores `.env`; keep it on your machine:

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

2. Open `.env` in a text editor, so that your values never become shell commands or land in your shell history. [Settings in .env](#settings-in-env) lists every setting and the characters a value must not contain.
   - Replace `CHANGE_ME` in `DATABASE_PASSWORD` with a password. Do this before the first start, because the PostgreSQL container keeps the value it finds then. Later you have to [change the password in the database](#change-the-database-password).
   - Replace `CHANGE_ME` in `SESSION_KEY` with a passphrase of 20 to 1024 characters. Read [The session passphrase](#the-session-passphrase) before you choose it.
   - Set `PUBLIC_URL` to the address of your [reverse proxy](#reverse-proxy), or delete the line if you use none.
3. Start the PostgreSQL container and the app. Compose downloads the app image; [Images](#images) lists its tags and how to build it yourself:

   ```sh
   docker compose up -d
   ```

4. Read the server's messages with `docker compose logs app`. It is ready when it prints `Listening on port 8080.`
5. Open the app in a browser right away and create the first admin on the setup page, because whoever completes the setup first becomes the admin. Use your `PUBLIC_URL`, or `http://localhost:8080` on the machine itself if you set none.
6. Open Administration from the account menu and enter the FinTS product ID, which bank access needs. [App settings in config.yaml](configuration.md) describes it.

## Settings in `.env`

Every value is plain text that you type yourself. No line needs a generated key or a connection URL. An empty line counts as missing and gets the default.

| Setting | Required | Default | Purpose |
| --- | --- | --- | --- |
| `DATABASE_PASSWORD` | Required | none | Password of the database user. The PostgreSQL container sets it on its first start. |
| `SESSION_KEY` | Required | none | A passphrase of 20 to 1024 characters that encrypts the stored username and PIN of each bank login, the FinTS session and the OIDC client secret. Read [The session passphrase](#the-session-passphrase) before you lose or change it. |
| `PUBLIC_URL` | Optional | none | The `https://` address users open through your [reverse proxy](#reverse-proxy), without a path. OIDC needs it. |
| `TRUSTED_PROXY` | Optional | none | The address of the reverse proxy as the container sees it, and only if no other client connects from it. [Trust the proxy's address](#trust-the-proxys-address) explains how to set this up. `.env.example` leaves the line out; add it once you know the address. |
| `DATABASE_HOST` | Optional | `postgres` | Host name or address of the database server. An absolute path, such as `/run/postgresql`, names the directory of its Unix socket. |
| `DATABASE_PORT` | Optional | `5432` | Port of the database server, 1 to 65535. |
| `DATABASE_NAME` | Optional | `finance` | Name of the database. |
| `DATABASE_USER` | Optional | `finance` | Database user. |

Leave out the four lines from `DATABASE_HOST` to `DATABASE_USER` for the PostgreSQL container. You need them only for your [own PostgreSQL server](#own-postgresql-server).

### Rules for values

Compose reads `.env` line by line and treats a few characters in an unquoted value specially. A password or passphrase must therefore not:

- contain `$`;
- contain a space followed by `#`;
- start or end with whitespace, such as a space or a tab;
- start with a quote (`'` or `"`).

Everything else reaches the app unchanged: letters, digits, `@`, `:`, `/`, `#`, `%`, `?`, `&` and other punctuation.

- Do not put quotes around a value.
- Do not keep the placeholder `CHANGE_ME`. The server refuses it as password and as passphrase.
- Do not export `DATABASE_PASSWORD` in the shell you run `docker compose` from. Compose then gives the shell value to the PostgreSQL container, while the app reads the value in `.env`.

### What does not belong in `.env`

- **FinTS product ID, registration and OIDC** live in [`config.yaml`](configuration.md). An admin changes them under Administration in the app or through the API.
- **Your ING username and PIN** are stored in the database, encrypted with `SESSION_KEY`, when you [add a bank login](banking-and-sync.md#add-a-bank-login).
- **`FRONTEND_DIR`** names the built web app. The image sets it itself.
- **`ML_PYTHON`** names the Python interpreter for [automatic goal tags](api.md#automatic-goal-tags), [automatic categories](api.md#automatic-categories) and the [cash forecast](api.md#cash-forecast). The image sets it itself. With an empty value the app tags payments to goals by a rule, sorts only bookings of known payees and forecasts the cash from averages.
- **`NODE_TLS_REJECT_UNAUTHORIZED`** switches off the certificate checks for the connections to the bank and the OIDC provider. The server does not start while it is set to anything other than `1` or an empty value.

## Start and stop

At every start the server does this in order:

1. It checks the settings from `.env`.
2. It reads `config.yaml`, or writes the default file on the first start.
3. It waits up to 30 seconds for the database, whether that is the PostgreSQL container or your [own server](#own-postgresql-server).
4. It applies pending migrations.
5. It prints `Listening on port 8080.`

| What you see in `docker compose logs app` | Meaning |
| --- | --- |
| `Waiting up to 30 seconds for the database.` | The database is not reachable yet. After 30 seconds the server reports that the database is unavailable and stops. |
| A message that names one or more settings of `.env` | A setting is missing or invalid, and the server stopped. Fix the value and run `docker compose up -d` again. |
| A message that names `config.yaml` | The file has a problem, and the server stopped. See [Start errors](configuration.md#start-errors). |
| `Savings goals: the model did not answer, so the rule tagged the bookings.` | The Python program failed, needed more than 1.5 GiB of memory or took longer than 60 seconds. The [rule](api.md#when-the-rule-tags-instead) took its place, and the next run asks the model again. |
| `Savings goals: a run could not be saved.` | A run that tags bookings to savings goals ended with an error, for example because the database was not reachable or another write held the user's data for more than 10 seconds. The server goes on, and the next run tags what was left. |
| `Automatic categories: the model did not answer, so only known payees were sorted.` | The Python program failed, needed more than 1.5 GiB of memory or took longer than 60 seconds. The server goes on, and the next run asks the model again. |
| `Automatic categories: a run could not be saved.` | A run that sorts bookings ended with an error, for example because the database was not reachable or another write held the user's data for more than 10 seconds. It stored nothing, and the server goes on. |
| `Cash forecast: the model did not answer, so the last forecast or the averages are used.` | The Python program failed, needed more than 2 GiB of address space or took longer than 120 seconds. The server goes on, and the next run asks the model again. The last forecast stays in use [as long as it fits](api.md#when-the-model-makes-the-cash). |
| `Cash forecast: a run could not be saved.` | A run that forecasts the cash ended with an error, for example because the database was not reachable or another write held the user's data for more than 10 seconds. It stored nothing, and the server goes on. |

If `DATABASE_PASSWORD` is missing or empty, Compose itself refuses to start with `Set DATABASE_PASSWORD in .env`.

To print a FinTS trace of every bank run to this log, start the server with `--debug`, as described in [Debug trace](banking-and-sync.md#debug-trace).

When you run `docker compose stop`:

- The server finishes open requests before it exits.
- It ends a run that sorts bookings or forecasts the cash, which then stores nothing. If the run is already saving, the server waits up to 5 seconds for it.
- It waits up to 30 seconds for running listings and syncs to finish, scheduled ones included. Compose gives the container 40 seconds (`stop_grace_period: 40s`) before it kills it.
- A run that is still going after that counts as interrupted. See [Interrupted runs](banking-and-sync.md#interrupted-runs).

## Containers and volumes

The `app` container:

- The API server is its main process and also serves the web app.
- Compose publishes it only on `127.0.0.1:8080` of your machine. You can choose [another host port](#another-host-port). Other machines reach it through your [reverse proxy](#reverse-proxy).
- It runs as an unprivileged user with a read-only file system, no Linux capabilities and no privilege escalation. It can write only to `/tmp` and to the `config` volume.
- A small init process passes the stop signal to the server.
- For [automatic goal tags](api.md#automatic-goal-tags), [automatic categories](api.md#automatic-categories) and the [cash forecast](api.md#cash-forecast) the server starts a Python program for a short time, never two at once:
  - Those for goal tags and for categories limit their own memory to 1.5 GiB. With 200 payees in 15 categories and 5,000 bookings with long texts, the sorting took about 190 MB.
  - The one for the cash forecast limits its own address space to 2 GiB and may take up to 120 seconds. On a fast disk a run took about 4 seconds and 700 MB of memory.
- If the machine cannot spare that memory, an admin can switch the cash forecast's model off under Administration → Instance settings.

The `postgres` container:

- It keeps its data in the `postgres-data` volume, which Compose names after the project, for example `fylgja_postgres-data`.
- It publishes no port. The app reaches it under the name `postgres`.
- Under rootful Docker, processes and host-network containers on your machine can still connect to its address on the project network, so only its password protects it.

`docker compose down` stops and removes both containers and keeps the volumes.

> **Adding `--volumes` to that command deletes all saved bookings and `config.yaml`.**

## Change the database password

The PostgreSQL container reads `DATABASE_PASSWORD` only when it creates the volume for the first time. Changing the value in `.env` later does not change the password, so change it in the database first. Do this now if you created the volume while `DATABASE_PASSWORD` still held `CHANGE_ME`, which earlier versions allowed.

1. Open an interactive `psql` session:

   ```sh
   docker compose exec postgres psql -U finance -d finance
   ```

2. At the `finance=#` prompt, type `\password finance` and enter the new value twice at the hidden prompts. It never appears on a command line or in your shell history. Follow the [rules for values](#rules-for-values) when you choose it.
3. Type `\q` to leave the session.
4. Put the new password into `DATABASE_PASSWORD` in `.env`.
5. Recreate the app container:

   ```sh
   docker compose up -d --force-recreate app
   ```

## Images

GitHub Actions builds the app image for `linux/amd64` and publishes it to `ghcr.io/shochraos/fylgja` only after all backend and frontend checks have passed. It contains the backend, its production dependencies with the patched `lib-fints`, the database migrations, the built web app, and Python with the packages for automatic categories and the cash forecast.

- **The model** of the cash forecast is part of the image, so the server downloads nothing when it runs. It is Chronos-3 mini by Amazon (`amazon/chronos-3-mini` on Hugging Face) at the revision `beab35ff4ac40b6a0c1c814cc2911c87af64cc2f`, under the Apache License 2.0. The image carries the text of that license with the library `chronos-forecasting`.
- **The size** has grown since release 1.1 by about 1.5 GB unpacked and 470 MB to download. The cash forecast accounts for 1.15 GB and 372 MB of that.

| Tag | Image |
| --- | --- |
| `latest` | The newest commit on `main`. |
| `release` | The highest released version. A fix for an older version line does not move it. |
| `X.Y.Z` | The release tagged `vX.Y.Z`. A pre-release tag such as `v1.3.0-rc.1` gets only its own tag, here `1.3.0-rc.1`. |

### Run only releases

`docker-compose.yml` uses `latest`, so you run every change that reaches `main`. To run only releases, name another tag in `compose.override.yaml`, next to any settings you already keep there:

```yaml
services:
  app:
    image: ghcr.io/shochraos/fylgja:release
```

### Update

1. Take a [backup](#backups), because the server applies pending migrations when it starts.
2. Download the image and recreate the container:

   ```sh
   docker compose pull app
   docker compose up -d
   ```

An update probably downloads the whole Python part of the image again, about 436 MB, even when nothing in it changed.

To go back to an older version, [restore](#restore) the database and `config.yaml` from a backup of that version, because no version undoes the migrations of a newer one. Release 1.1 also refuses a `config.yaml` that a newer version wrote, because it does not know the key `forecast`.

### Use a private package

If the package is private, log in once on each machine with `docker login ghcr.io`, your GitHub username and a personal access token with the `read:packages` scope.

- When Compose cannot download the image, `docker compose up -d` builds it from your checkout instead, while `docker compose pull app` fails.
- Docker Compose does not read the login of `podman login`. With Podman, download a private image with `podman pull ghcr.io/shochraos/fylgja:latest`, or the tag you use, instead of `podman compose pull app`.

### Build the image yourself

Run `docker compose build app` before `docker compose up -d`, and again after every `git pull`. The local build carries the tag named in `image:`, so the next `docker compose pull app` replaces it with the published image.

### Use your own Compose file

1. Copy the `app` service and the `config` volume from `docker-compose.yml`.
2. Leave out `build: .` and keep the other settings of the service. The read-only file system and the dropped capabilities protect the app, and the init process and the stop grace period let the server stop cleanly.
3. Choose the database:
   - For the PostgreSQL container, copy the `postgres` service and its volume as well.
   - For your own server, leave out the service's `depends_on` and point `DATABASE_HOST` at the server, as described in [Own PostgreSQL server](#own-postgresql-server). Compose refuses a file in which `app` depends on a service the file does not define.

## Own PostgreSQL server

You can use your own PostgreSQL server instead of the PostgreSQL container. The server must meet these conditions:

- **Privileges:** the user has the `CREATE` privilege on the database itself, not only on a schema, and may create tables in that database. The user needs this on every start, because each start applies the migrations and the migration tool first runs `CREATE SCHEMA IF NOT EXISTS "drizzle"`.
- **Network:** the app always connects without TLS, so use a server on the same machine or on a network you trust.

1. Create `compose.override.yaml` next to `docker-compose.yml`. Compose reads it with every command, and Git ignores it:

   ```yaml
   services:
     postgres:
       profiles: [disabled]
   ```

   Compose starts a service with a profile only when that profile is active or you name the service. `docker compose up -d` without a service name then starts only the app.
2. Set `DATABASE_HOST` in `.env`. Inside the container, `localhost` is the container itself, so use a host name or address that the container can reach.
3. Set `DATABASE_PORT`, `DATABASE_NAME` and `DATABASE_USER` if they differ from the defaults, and set `DATABASE_PASSWORD` to the password of that user.
4. If the server runs in a container on another network, add that network to the app in `compose.override.yaml`. The steps for the own server in `.github/workflows/backend.yml` show such a file.
5. Run `docker compose up -d`.

The app reads only the `DATABASE_` settings. It removes `PGHOST`, `PGSSLMODE` and every other variable that starts with `PG` from its environment before it connects.

## Another host port

The app always listens on port 8080 inside its container, and Compose publishes that port on `127.0.0.1:8080`. To publish another port of your machine, for example 9090:

1. Put this into `compose.override.yaml`, in the same file as the lines for an own server if you have them:

   ```yaml
   services:
     app:
       ports: !override
         - '127.0.0.1:9090:8080'
   ```

   `!override` replaces the port list and needs Compose 2.24.4 or later. Without it, Compose adds the new entry and also keeps `127.0.0.1:8080`.
2. Run `docker compose up -d` again.
3. Point your reverse proxy at the new port. Without a public URL, open the app as `http://localhost:9090`.

## Run as another user

The app container runs as the image's user `bun` with UID and GID 1000, and the PostgreSQL container as its own `postgres` user. Some hosts keep all app folders under one fixed user and group, for example `99:100` on Unraid. To run both containers as that user, give each service a `user:` line and a folder on your machine that belongs to it.

1. If you already use Fylgja, take a [backup](#backups). The new folders start out empty.
2. Create both folders and set their owner before the first start, because the containers cannot change it themselves. The last command closes the folders to every other user. Run these commands as root, for example with `sudo`:

   ```sh
   mkdir -p /mnt/user/appdata/fylgja/config /mnt/user/appdata/fylgja/postgres
   chown 99:100 /mnt/user/appdata/fylgja/config /mnt/user/appdata/fylgja/postgres
   chmod 700 /mnt/user/appdata/fylgja/config /mnt/user/appdata/fylgja/postgres
   ```

   Rootless Podman gives the container's users other IDs on your machine. There, create the folders as your own user, and then set the owner and the mode with `podman unshare chown 99:100` and `podman unshare chmod 700`, each followed by both folders.
3. Name the user and the folders in `compose.override.yaml`, next to any settings you already keep there:

   ```yaml
   services:
     app:
       user: '99:100'
       volumes:
         - /mnt/user/appdata/fylgja/config:/config
     postgres:
       user: '99:100'
       volumes:
         - /mnt/user/appdata/fylgja/postgres:/var/lib/postgresql
   ```

   - On a host that enforces SELinux, such as Fedora, add `:z` to the end of both volume lines so that the containers may use the folders.
   - If you use your own PostgreSQL server, leave out the `postgres` lines and its folder.
4. Run `docker compose up -d` to start both containers.
5. If you took a backup, [restore](#restore) it now. With your own PostgreSQL server, restore only `config.yaml`, because the database did not move.

> Every process that runs as this user and can reach the folders can read your bookings without the database password and replace `config.yaml`. An example is another container that runs as `99:100` and mounts all of `/mnt/user/appdata`. If other apps use this user, choose a UID that no other app uses, or keep the Fylgja folders out of their mounts and out of network shares.

What to know about the folders:

- Compose mounts each folder in place of the named volume at the same path. After a move the old volumes keep their data until you remove them.
- `docker compose down --volumes` does not delete the folders.
- The image does not read `PUID` or `PGID`. Those variables need a container that starts as root, and the app container never does.

If the server stops, its message shows the cause:

| Message | Cause |
| --- | --- |
| `Could not read config.yaml` | You set `user:` but kept the `config` volume. A new volume copies the owner and mode of `/config` in the image, which only UID 1000 can open. |
| `Could not create config.yaml` | The `config` folder does not belong to the user you named. |

## Reverse proxy

Users reach the app over HTTPS through your own reverse proxy. The proxy must:

- terminate TLS for the address users open, for example `https://finance.example.internal`;
- forward every request over plain HTTP, the web app's pages and files as well as everything under `/api/`;
- send the requests to `127.0.0.1:8080`, to the [host port](#another-host-port) you chose, or to `app:8080` on a [network it shares with the app](#trust-the-proxys-address);
- leave the path, the `Origin`, `Cookie` and `Content-Type` headers and the `Set-Cookie` header of the answer unchanged;
- set `X-Forwarded-For` to the address of the client.

Then set `PUBLIC_URL` in `.env` to the `https://` address users open, without a path:

- The server accepts a write only when its `Origin` header equals this address, and it builds the OIDC redirect address from it.
- An `http://` address is accepted only for `localhost` and `127.0.0.1`.
- The server never reads `X-Forwarded-Proto` or `X-Forwarded-Host`.

`PUBLIC_URL` and `TRUSTED_PROXY` are read when the server starts. After changing them, run `docker compose up -d --force-recreate app`. An invalid value stops the server with a message that names the setting.

### Trust the proxy's address

`TRUSTED_PROXY` takes the address from which the container sees the proxy's connections: IP addresses or CIDRs, separated by commas.

- The server reads `X-Forwarded-For` only on connections from these addresses, and uses the client address to limit failed sign-ins and wrong current passwords. IPv6 clients count by their /64 network.
- Without the setting, the server ignores the header and counts every client behind the proxy as one.
- List only addresses that clients cannot connect from directly, because a listed address can claim any client address.
- Do not list the gateway of the project's network. Under Docker, every process on your machine that connects to `127.0.0.1:8080` reaches the container from that gateway, not only the proxy, so each of them could choose the client address that the sign-in limits count. Under rootless Podman, connections from your machine can likewise all arrive from one address.
- A proxy that runs directly on your machine, outside a container, cannot be told apart from other processes on it. Leave the setting out then, and the sign-in limits count all clients together.

To give the proxy an address of its own, run it in a container on a network that only it and the app share:

1. Create the network once:

   ```sh
   docker network create --subnet 172.30.0.0/24 --ip-range 172.30.0.128/25 finance-proxy
   ```

   `--ip-range` keeps the addresses that containers get automatically, such as the app's, in the upper half of the network, so `172.30.0.2` stays free for the proxy.
2. Attach the proxy container to `finance-proxy` with the fixed address `172.30.0.2` in its own configuration. Let no other container join this network.
3. Add the app to the network in `compose.override.yaml`. Keep `default` in the list, because the app reaches the PostgreSQL container on it:

   ```yaml
   services:
     app:
       networks:
         default: {}
         finance-proxy: {}

   networks:
     finance-proxy:
       external: true
   ```

4. Put `TRUSTED_PROXY=172.30.0.2` into `.env`.
5. Run `docker compose up -d`.
6. Point the proxy at `http://app:8080`.

### Limit the request rate

The app limits failed sign-ins and wrong current passwords per username and client, and it handles at most eight setup, sign-in and registration requests at a time. It does not limit how many requests one client may send. If the app is reachable from the internet, limit the request rate per client at the proxy, at least for these routes:

- `POST /api/setup`
- `POST /api/auth/login`
- `POST /api/auth/register`
- `GET /api/auth/oidc/start`

## Backups

Back up three things:

- **The database**, the only place that holds the bookings, balances and checkpoints.
- **`config.yaml`**, the only place that holds the app settings.
- **`.env`**, because a restored database and a restored `config.yaml` need the same `SESSION_KEY` as the installation they came from.

> Store the files privately. The dump contains your bookings in plain text, the encrypted FinTS session and the encrypted username and PIN of every bank login. `config-backup.yaml` contains the encrypted OIDC client secret.

### Back up

1. Delete or move an older `finance-backup.dump` and an older `config-backup.yaml`. The shell writes into an existing file without changing its permissions, so only a new file gets the private permissions.
2. Save the database of the PostgreSQL container and `config.yaml`:

   ```sh
   (umask 077; docker compose exec -T postgres pg_dump -U finance -d finance --format=custom > finance-backup.dump)
   (umask 077; docker compose run --rm -T --entrypoint cat app /config/config.yaml > config-backup.yaml)
   ```

3. Keep a copy of `.env` with both files.

### Restore

Use a backup whose checkpoints are at most 88 days before today, because the next bank read must start on or before the restored checkpoint. A backup from an older version works too, because the server updates the restored database when it starts.

These steps restore into a second database and then swap the names, so your current database stays until you delete it. Step 4 replaces the current `config.yaml`. If you may want to go back, save that file first under another name than `config-backup.yaml`, because step 4 reads that one.

1. Stop the server with `docker compose stop app`.
2. Restore the backup into a new database:

   ```sh
   docker compose exec -T postgres createdb -U finance finance_restored
   docker compose exec -T postgres pg_restore -U finance -d finance_restored --single-transaction < finance-backup.dump
   ```

   If `pg_restore` reports an error, stop here. Your current database has not changed. Remove the new one with `docker compose exec -T postgres dropdb -U finance finance_restored`, then start the server again or use another backup.
3. Swap the two databases:

   ```sh
   docker compose exec -T postgres psql -U finance -d postgres -c 'alter database finance rename to finance_before_restore' -c 'alter database finance_restored rename to finance'
   ```

4. Restore `config.yaml`:

   ```sh
   docker compose run --rm -T --entrypoint sh app -c 'umask 077; cat > /config/config.yaml' < config-backup.yaml
   ```

5. Start the server again with `docker compose up -d`.
6. When everything is back, delete the replaced database. The next restore needs its name.

   ```sh
   docker compose exec -T postgres dropdb -U finance finance_before_restore
   ```

For your own PostgreSQL server, run the same database steps against that server, with your own names and a role that may create databases. The two `config.yaml` commands stay the same.

## Check automatic categories on your own data

This check shows how well [automatic categories](api.md#automatic-categories) would have sorted the bookings that you sorted yourself. It goes through your months as if each one were new, learns only from the months before it, and prints percentages. It changes nothing in the database, and your server can keep running.

You need bookings that you sorted by hand in at least two months.

1. Run the check with your username in place of `alice`:

   ```sh
   docker compose run --rm --no-deps --entrypoint bun app run --no-env-file scripts/check-categories.ts alice
   ```

2. Read the lines, for example:

   ```text
   Known payees: 84 % of bookings, 97 % right
   Model, sorted by itself: 6 % of bookings, 96 % right
   Suggestions: 5 % of bookings, 44 % right (fewer than 20 payees)
   Not sorted: 5 % of bookings
   ```

3. If too much of the first two lines is wrong for you, switch **Sort new bookings** off in the panel of the Categories page.

| Line | Bookings it counts |
| --- | --- |
| `Known payees` | Those of a payee that you had sorted into only one category in the months before. |
| `Model, sorted by itself` | Those that the model was sure enough to sort. |
| `Suggestions` | Those for which the app would only have suggested a category. |
| `Not sorted` | The rest. |
| `Model: not asked in any month` | None. This line replaces the two lines `Model, sorted by itself` and `Suggestions` when the check never asked the model. |

- The first percentage is the share of all bookings that you sorted yourself after your first month. The second one says how many of the line's bookings got the category you chose, rounded down.
- `none` means that the line has no booking.
- A note in brackets warns you that the line rests on little data:
  - `(fewer than 20 payees)`: a single payee can move the share that was right a lot, however many bookings it has.
  - `(asked about fewer than 20 payees)`: the model had few chances to sort anything, so `none` says little about it.
  - `(fewer than 20 bookings)`: you sorted few bookings in all after your first month.
- The check does not ask the model about a month when the model would have fewer than 20 payees, or only one category, from the months before to learn from. It also does not ask when the month has only bookings of known payees.
- The check learns once a month, but the app learns after every sync. Known payees are therefore rarer in the check than they will be in the app.
- If something stops the check, it prints one line that says why, and no percentages.

## Check the cash forecast on your own data

This check shows how well the model of the [cash forecast](api.md#cash-forecast) would have forecast your own past. It goes back to earlier days, forecasts from what the app knew on each of them, and compares the result with what came. It prints percentages only and changes nothing in the database, and your server can keep running.

You need at least 3 complete months of history and 30 known days after them on the cash accounts, which are those that the [runs of the model](api.md#when-the-model-runs) read.

1. Run the check with your username in place of `alice`:

   ```sh
   docker compose run --rm --no-deps --entrypoint bun app run --no-env-file scripts/check-forecast.ts alice
   ```

2. Read the lines. They look like this example, whose figures are invented:

   ```text
   Compared on 24 days of your history. A miss is given in percent of a month's spending.
   Lowest balance in 30 days: model 31 %, rules 38 %, unchanged balance 36 %
   Balance in 30 days: model 47 %, rules 52 %, unchanged balance 50 %
   Balance in 90 days: model 74 %, rules 83 %, unchanged balance 72 %
   Balance in 180 days: model 88 %, rules 104 %, unchanged balance 85 %
   ```

3. Look at the line `Lowest balance in 30 days`. If the model does not miss by less than the rules there, switch off **Forecast with the Chronos model** under Administration → Instance settings. The switch holds for all users of the server.

| Forecast | How it is made |
| --- | --- |
| `model` | The model's cash, as the app would have shown it. After its 180 days it continues with the rules. |
| `rules` | The cash of the rules with the longest average that was available on that day. |
| `unchanged balance` | The last known balance, as if nothing happened. |

- The check compares the 1st, 11th and 21st of each month that have 3 complete months before them and 30 known days after them, at most the newest 36. It leaves out a day before which no money left the accounts.
- Each percentage is the average miss, too high or too low alike, in relation to the money that left the cash accounts in an average month before that day, transfers included, over at most 12 complete months. The model's is rounded up and the others down.
- `(fewer than 5 days)` warns you that the line rests on little data. `not enough history` means that no compared day has a known balance that far ahead.
- The check ignores your assumptions and your choices on monthly payments. It counts a planned event only on days after you entered it, and it uses your categories as they are now.
- If something stops the check, it prints one line that says why, and no percentages.

## Check before you update

A server on release 1.1 has neither automatic categories nor the model for the cash forecast. You can run both checks from a newer image beside it:

1. Choose a tag that has both and that your Compose file does not use, for example `latest` when it names `release`. Your server then keeps its own image.
2. Find the network on which the app reaches the database. For the PostgreSQL container, `docker network ls` lists it. Compose names it after the project, for example `fylgja_default`.
3. Run a check from the folder that holds your `.env`, with your tag, network and username:

   ```sh
   docker run --rm --pull always --network fylgja_default --env-file .env --entrypoint bun ghcr.io/shochraos/fylgja:latest run --no-env-file scripts/check-categories.ts alice
   ```

   For the cash forecast, put `scripts/check-forecast.ts` in place of `scripts/check-categories.ts`.

   The command reads only `.env`. If your Compose file sets a `DATABASE_` value under `environment`, add it, for example `--env DATABASE_HOST=my-postgres`.

## The session passphrase

`SESSION_KEY` is a passphrase that you choose and type into `.env` as plain text. The app derives an encryption key from it and encrypts with that key:

- the username and PIN of every bank login;
- the FinTS session that ING assigned to each bank login;
- the OIDC client secret in `config.yaml`.

Your bookings, balances and checkpoints are not encrypted, so a lost or changed passphrase leaves them intact. The server refuses to start without a valid passphrase.

- **Choose a long passphrase that you use nowhere else.** Whoever has a copy of the database or of `config.yaml` can try to guess it, and its strength decides how well your stored PINs resist.
- **Keep a copy of `.env` with your backups.**
- **It is used exactly as written**, including spaces. It takes 20 to 1024 characters, counted as characters, not bytes.
- **The key comes from Argon2id**, which takes a moment and 64 MiB of memory at every start of the server. The derivation uses a fixed salt, so two installations with the same passphrase get the same key.

### If the passphrase is lost or changed

1. Try to put the previous passphrase back into `.env`, for example from the copy you keep with your backups, and run `docker compose up -d --force-recreate app`. If that works, you are done.
2. Otherwise save the username and PIN of each bank login again. In the web app, open Settings → Banks and sync and choose Change login in the login's menu. Through the API, use `PUT /api/bank-logins/:id/credentials`.
3. Start a listing or sync. It logs in as a new installation, and ING registers it as a new device. If ING asks for approval, follow [Approval](banking-and-sync.md#approval).
4. If you use OIDC, enter the client secret again under Administration → Instance settings. Through the API, save the OIDC settings with `PUT /api/admin/settings` including `clientSecret`; a save without it answers `invalidRequest` and changes nothing.

Until you do this, the app shows the loss as follows:

| What | What you see |
| --- | --- |
| Bank logins | Each login shows `credentials: "unreadable"`, and every listing or sync of it ends with `credentialsUnreadable`. |
| OIDC sign-in | OIDC is off. The sign-in options hide the button, `GET /api/auth/oidc/start` sends the browser back with `oidcNotConfigured`, and `POST /api/auth/oidc/link` answers `oidcNotConfigured`. |
| Instance settings | `GET /api/admin/settings` shows the client secret as not set (`"clientSecretSet": false`). |

### If only the FinTS session cannot be used

A run can decrypt the username and PIN but still end with `failed` because of the stored FinTS session:

| Reason | Cause | What to do |
| --- | --- | --- |
| `sessionUnreadable` | The server cannot decrypt the session. | Save the username and PIN again. |
| `sessionFormatUnknown` | A newer version of the app saved the session, or it is damaged. | Update the app first. If it is already current, save the username and PIN again. |

A save of the username and PIN keeps the stored session only when the username is the same as before and the server can still open the session. Otherwise it discards the session, and the next run logs in as a new installation, which ING registers as a new device. Like every save, it also lifts an [authentication halt](banking-and-sync.md#authentication-halt).
