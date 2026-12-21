# Deployment

This guide covers running Fylgja with Docker or Podman: the `.env` settings, the database, the network setup, backups and the session passphrase. The settings an admin changes at runtime are in [App settings in config.yaml](configuration.md).

## Docker

The app runs in a container: the API server is its main process and also serves the web app. You need Docker with Compose 2.20 or later, or rootless Podman with `podman compose`. With Podman, enable its API socket once with `systemctl --user enable --now podman.socket`; `podman compose` must use Docker Compose 2.20 or later as its provider. The commands below use Docker; with Podman, replace `docker` with `podman` in every command. All commands run from the repository root.

Create your private configuration file from the template. `.env` is ignored by Git and must stay on your machine:

```sh
cp .env.example .env
chmod 600 .env
```

Open `.env` in a text editor and replace every placeholder, so that your values never become shell commands or land in your shell history. Every value is plain text that you type yourself; no line needs a generated key or a connection URL. The server refuses the placeholder passphrase and the placeholder password `CHANGE_ME`. Replace `CHANGE_ME` in `DATABASE_PASSWORD` before the first start: the PostgreSQL container takes whatever value it finds then, and afterwards you would have to change the password in the database as described below.

| Setting | Required | Default | Purpose |
| --- | --- | --- | --- |
| `DATABASE_PASSWORD` | Required | none | Password of the database user. The PostgreSQL container sets it on its first start. |
| `SESSION_KEY` | Required | none | A passphrase of 20 to 1024 characters that encrypts the stored username and PIN of each bank login, the FinTS session and the OIDC client secret. Read [the session passphrase](#the-session-passphrase) before you lose or change it. |
| `PUBLIC_URL` | Optional | none | The `https://` address users open through your [reverse proxy](#reverse-proxy), without a path. OIDC needs it. |
| `TRUSTED_PROXY` | Optional | none | The address of the reverse proxy as the container sees it, and only if no other client connects from it. The [reverse proxy section](#reverse-proxy) explains how to set this up. `.env.example` leaves the line out; add it once you know the address. |
| `DATABASE_HOST` | Optional | `postgres` | Host name or address of the database server. An absolute path, such as `/run/postgresql`, names the directory of its Unix socket. |
| `DATABASE_PORT` | Optional | `5432` | Port of the database server, 1 to 65535. |
| `DATABASE_NAME` | Optional | `finance` | Name of the database. |
| `DATABASE_USER` | Optional | `finance` | Database user. |

Leave out the four `DATABASE_HOST` to `DATABASE_USER` lines for the PostgreSQL container; you need them only for your [own PostgreSQL server](#own-postgresql-server). An empty line counts as missing and gets the default.

Compose reads `.env` line by line and treats a few characters in an unquoted value specially. A password or passphrase must therefore not contain `$`, must not contain a space followed by `#`, must not start or end with whitespace such as a space or a tab, and must not start with a quote (`'` or `"`). Everything else, including letters, digits, `@`, `:`, `/`, `#`, `%`, `?`, `&` and other punctuation, reaches the app unchanged. Do not put quotes around a value. Do not export `DATABASE_PASSWORD` in the shell you run `docker compose` from: Compose then gives the shell value to the PostgreSQL container, while the app reads the value in `.env`.

The server does not start while `NODE_TLS_REJECT_UNAUTHORIZED` is set to anything other than `1` or an empty value, because that variable switches off the certificate checks for the connections to the bank and the OIDC provider.

The FinTS product ID, registration and OIDC are not in `.env`. They live in [`config.yaml`](configuration.md), and an admin changes them under Administration in the app or through the API.

Your ING username and PIN never go into `.env`. A bank login that you add in the web app or through the [API](banking-and-sync.md#bank-logins-and-sync-now) stores them in the database, encrypted with `SESSION_KEY`.

Compose downloads the app image `ghcr.io/shochraos/fylgja:latest` from the GitHub Container Registry; [Images](#images) lists the other tags and how to build the image yourself. The image contains the backend, its production dependencies with the patched `lib-fints`, the database migrations and the built web app. The image sets `FRONTEND_DIR` to the web app itself; leave it out of `.env`. Then start the PostgreSQL container and the API server:

```sh
docker compose up -d
```

The server reads `.env`, then reads `config.yaml` or writes the default file on the first start, waits for the database, applies pending migrations, then prints `Listening on port 8080.` Read its messages with `docker compose logs app`. While the database is not reachable yet, it prints `Waiting up to 30 seconds for the database.` If a setting in `.env` is missing or invalid, the server prints one message that names the setting and stops; fix the value and run `docker compose up -d` again. A problem with `config.yaml` stops it the same way, as described in [App settings in config.yaml](configuration.md). Compose publishes the server only on `127.0.0.1:8080` of your machine; you can [choose another host port](#another-host-port). Other machines reach it through your [reverse proxy](#reverse-proxy). Then open the app in a browser and create the first admin on the setup page, at your `PUBLIC_URL` or, if you set none, at `http://localhost:8080` on the machine itself. Do this right after the first start: whoever completes the setup first becomes the admin.

To have the server print a FinTS trace of every bank run to this log, start it with `--debug`, as described in [Debug trace](banking-and-sync.md#debug-trace).

The PostgreSQL container keeps its data in the `postgres-data` volume, which Compose names after the project, for example `fylgja_postgres-data`. It publishes no port; the app reaches it under the name `postgres`. Under rootful Docker, processes and host-network containers on your machine can still connect to its address on the project network, so only its password protects it. If you created the volume while `DATABASE_PASSWORD` still held `CHANGE_ME`, which earlier versions allowed, change the password now as described below. `docker compose down` stops and removes both containers and keeps the volumes. Adding `--volumes` to that command deletes all saved bookings and `config.yaml`.

The server waits up to 30 seconds for the database before it reports that the database is unavailable. This applies to the PostgreSQL container and to your [own PostgreSQL server](#own-postgresql-server).

The PostgreSQL container reads `DATABASE_PASSWORD` only when it creates the volume for the first time. Changing the value in `.env` later does not change the password. To change it, set the new password in the database first, then put it into `DATABASE_PASSWORD` and run `docker compose up -d --force-recreate app`. Open an interactive `psql` session:

```sh
docker compose exec postgres psql -U finance -d finance
```

At the `finance=#` prompt, type `\password finance`, enter the new value twice at the hidden prompts, then type `\q`. The password never appears on a command line or in your shell history. Follow the `.env` rules above when you choose it.

The app container runs as an unprivileged user with a read-only file system, no Linux capabilities and no privilege escalation; it can write only to `/tmp` and to the `config` volume. `docker compose stop` reaches the server through a small init process, and the server finishes open requests before it exits. It also waits up to 30 seconds for a listing or sync started through the API to finish. Compose gives the container 40 seconds (`stop_grace_period: 40s`) before it kills it. A run that is still going when the server stops counts as interrupted; see [Bank logins and Sync now](banking-and-sync.md#bank-logins-and-sync-now). Every start of the server applies pending migrations first.

## Images

GitHub Actions builds the app image for `linux/amd64` and publishes it to `ghcr.io/shochraos/fylgja` only after all backend and frontend checks have passed:

| Tag | Image |
| --- | --- |
| `latest` | The newest commit on `main`. |
| `release` | The highest released version. A fix for an older version line does not move it. |
| `X.Y.Z` | The release tagged `vX.Y.Z`. A pre-release tag such as `v1.3.0-rc.1` gets only its own tag, here `1.3.0-rc.1`. |

`docker-compose.yml` uses `latest`, so you run every change that reaches `main`. To run only releases, name another tag in `compose.override.yaml`, next to any settings you already keep there:

```yaml
services:
  app:
    image: ghcr.io/shochraos/fylgja:release
```

To update, download the image and recreate the container. The server applies pending migrations when it starts, so take a [backup](#backups) first:

```sh
docker compose pull app
docker compose up -d
```

If the package is private, log in once on each machine with `docker login ghcr.io`, your GitHub username and a personal access token with the `read:packages` scope. When Compose cannot download the image, `docker compose up -d` builds it from your checkout instead, while `docker compose pull app` fails. Docker Compose does not read the login of `podman login`, so with Podman download a private image with `podman pull ghcr.io/shochraos/fylgja:latest`, or the tag you use, instead of `podman compose pull app`.

To build the image yourself, run `docker compose build app` before `docker compose up -d`, and again after every `git pull`. The local build carries the tag named in `image:`, so the next `docker compose pull app` replaces it with the published image.

To run the app from a Compose file of your own, copy the `app` service and the `config` volume from `docker-compose.yml`, leave out `build: .`, and keep the other settings of the service. The read-only file system and the dropped capabilities protect the app, and the init process and the stop grace period let the server stop cleanly, as described above. Either copy the `postgres` service and its volume as well, or leave out the service's `depends_on` and point `DATABASE_HOST` at your database as described in [Own PostgreSQL server](#own-postgresql-server); Compose refuses a file in which `app` depends on a service the file does not define.

## Own PostgreSQL server

You can use your own PostgreSQL server instead of the PostgreSQL container. Create `compose.override.yaml` next to `docker-compose.yml`. Compose reads it with every command, and Git ignores it:

```yaml
services:
  postgres:
    profiles: [disabled]
```

Compose starts a service with a profile only when that profile is active or you name the service, so `docker compose up -d` without a service name starts only the app. Then set `DATABASE_HOST`, and if they differ from the defaults `DATABASE_PORT`, `DATABASE_NAME` and `DATABASE_USER`, in `.env`, and set `DATABASE_PASSWORD` to the password of that user. Inside the container, `localhost` is the container itself, so use a host name or address that the container can reach. If the server runs in a container on another network, add that network to the app in the same file; the steps for the own server in `.github/workflows/backend.yml` show such a file.

Each start applies the migrations, and the migration tool first runs `CREATE SCHEMA IF NOT EXISTS "drizzle"`. The user therefore needs the `CREATE` privilege on the database itself, not only on a schema, on every start, and must be allowed to create tables in that database.

The app always connects without TLS, so use a server on the same machine or on a network you trust. It removes `PGHOST`, `PGSSLMODE` and every other variable that starts with `PG` from its environment before it connects, and reads only the `DATABASE_` settings above.

## Another host port

The app always listens on port 8080 inside its container, and Compose publishes that port on `127.0.0.1:8080`. To publish another port of your machine, for example 9090, put this into `compose.override.yaml`, in the same file as the lines for an own server if you have them:

```yaml
services:
  app:
    ports: !override
      - '127.0.0.1:9090:8080'
```

`!override` replaces the port list; without it, Compose adds the new entry and also keeps `127.0.0.1:8080`. It needs Compose 2.24.4 or later. Run `docker compose up -d` again, then point your reverse proxy at the new port. Without a public URL, open the app as `http://localhost:9090`.

## Run as another user

The app container runs as the image's user `bun` with UID and GID 1000, and the PostgreSQL container as its own `postgres` user. Some hosts keep all app folders under one fixed user and group, for example `99:100` on Unraid. To run both containers as that user, give each service a `user:` line and a folder on your machine that belongs to it. The image does not read `PUID` or `PGID`: those variables need a container that starts as root, and the app container never does.

The folders start out empty. If you already use Fylgja, take a [backup](#backups) before you follow these steps, and restore it after the first start with the folders.

Create both folders and set their owner before the first start, because the containers cannot change it themselves. Run these commands as root, for example with `sudo`:

```sh
mkdir -p /mnt/user/appdata/fylgja/config /mnt/user/appdata/fylgja/postgres
chown 99:100 /mnt/user/appdata/fylgja/config /mnt/user/appdata/fylgja/postgres
```

Rootless Podman gives the container's users other IDs on your machine. There, create the folders as your own user and set the owner with `podman unshare chown 99:100` followed by both folders.

Then name the user and the folders in `compose.override.yaml`, next to any settings you already keep there. On a host that enforces SELinux, such as Fedora, add `:z` to the end of both volume lines so that the containers may use the folders. If you use your own PostgreSQL server, leave out the `postgres` lines and its folder.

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

Run `docker compose up -d` to start both containers. Compose mounts each folder in place of the named volume at the same path. `docker compose down --volumes` does not delete the folders, and after a move the old volumes keep their data until you remove them.

The `config` volume itself works only with the image's default user: a new volume copies the owner and mode of `/config` in the image, which only UID 1000 can open, so the server stops with `Could not read config.yaml` when it runs as anyone else. If it stops with `Could not create config.yaml` instead, the `config` folder does not belong to the user you named.

## Reverse proxy

Users reach the app over HTTPS through your own reverse proxy. The proxy must:

- terminate TLS for the address users open, for example `https://finance.example.internal`;
- forward every request, the web app's pages and files as well as everything under `/api/`, over plain HTTP to `127.0.0.1:8080`, to the [host port](#another-host-port) you chose, or to `app:8080` on a network it shares with the app, as described below, with its path, its `Origin`, `Cookie` and `Content-Type` headers and the `Set-Cookie` header of the answer unchanged;
- set `X-Forwarded-For` to the address of the client.

Set `PUBLIC_URL` to the `https://` address users open, without a path. The server accepts a write only when its `Origin` header equals this address, and it builds the OIDC redirect address from it. An `http://` address is accepted only for `localhost` and `127.0.0.1`. The server never reads `X-Forwarded-Proto` or `X-Forwarded-Host`.

Set `TRUSTED_PROXY` to the address from which the container sees the proxy's connections. It takes IP addresses or CIDRs, separated by commas. The server reads `X-Forwarded-For` only on connections from these addresses and uses the client address to limit failed sign-ins; IPv6 clients count by their /64 network. Without the setting, it ignores the header and counts every client behind the proxy as one. List only addresses that clients cannot connect from directly, because a listed address can claim any client address.

Do not list the gateway of the project's network. Under Docker, every process on your machine that connects to `127.0.0.1:8080`, not only the proxy, reaches the container from that gateway, so listing it would let any of them choose the client address that the sign-in limits count. Under rootless Podman, connections from your machine can likewise all arrive from one address. Trust an address only if the proxy alone connects from it: run the proxy in a container, put that container and the app on a network of their own, give the proxy a fixed address there and list that address. For example, create the network once:

```sh
docker network create --subnet 172.30.0.0/24 --ip-range 172.30.0.128/25 finance-proxy
```

Attach the proxy container to `finance-proxy` with the fixed address `172.30.0.2` in its own configuration, and add the app to the network in `compose.override.yaml`:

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

Keep `default` in the list, because the app reaches the PostgreSQL container on it. `--ip-range` keeps the addresses that containers get automatically, such as the app's, in the upper half of the network, so `172.30.0.2` stays free for the proxy. Put `TRUSTED_PROXY=172.30.0.2` into `.env`, run `docker compose up -d`, and point the proxy at `http://app:8080`. Let no other container join `finance-proxy`. A proxy that runs directly on your machine, outside a container, cannot be told apart from other processes on it; leave the setting out then, and the sign-in limits count all clients together.

The app limits failed sign-ins per username and client, and it handles at most eight setup, sign-in and registration requests at a time. It does not limit how many requests one client may send. If the app is reachable from the internet, limit the request rate per client at the proxy, at least for `POST /api/setup`, `POST /api/auth/login`, `POST /api/auth/register` and `GET /api/auth/oidc/start`.

Both settings are read when the server starts. After changing them, run `docker compose up -d --force-recreate app`. An invalid value stops the server with a message that names the setting.

## Backups

The bookings, balances and checkpoints exist only in the database, and the app settings only in `config.yaml`. Back up both, and keep a copy of `.env` with them. Back up the database with `pg_dump`. For the PostgreSQL container, these commands save the database and `config.yaml`:

```sh
(umask 077; docker compose exec -T postgres pg_dump -U finance -d finance --format=custom > finance-backup.dump)
(umask 077; docker compose run --rm -T --entrypoint cat app /config/config.yaml > config-backup.yaml)
```

Delete or move an older `finance-backup.dump` first, and an older `config-backup.yaml` too: the shell writes into an existing file without changing its permissions, so only a new file gets the private permissions.

Store both files privately: the dump contains your bookings in plain text, the encrypted FinTS session and the encrypted username and PIN of every bank login, and `config-backup.yaml` contains the encrypted OIDC client secret. To restore them, stop the server first with `docker compose stop app`, and start it again with `docker compose up -d` afterwards:

```sh
docker compose exec -T postgres pg_restore -U finance -d finance --clean --if-exists < finance-backup.dump
docker compose run --rm -T --entrypoint sh app -c 'cat > /config/config.yaml' < config-backup.yaml
```

For your own PostgreSQL server, run `pg_dump` and `pg_restore` against that server; the two `config.yaml` commands stay the same. A restored database and a restored `config.yaml` need the same `SESSION_KEY` as the installation they came from. The next bank read must start on or before the restored checkpoint, so restore from a backup whose checkpoints are at most 88 days before today.

## The session passphrase

`SESSION_KEY` is a passphrase of 20 to 1024 characters that you choose and type into `.env` as plain text. The app uses it exactly as written, including spaces, and counts characters, not bytes. It derives the encryption key from it with Argon2id, which takes a moment and 64 MiB of memory at every start of the server. The derivation uses a fixed salt, so two installations with the same passphrase get the same key. Choose a long passphrase that you use nowhere else: whoever has a copy of the database or of `config.yaml` can try to guess it, and its strength decides how well your stored PINs resist.

The passphrase encrypts the username and PIN of every bank login, the FinTS session that ING assigned to each bank login, and the OIDC client secret in `config.yaml`. Your bookings, balances and checkpoints are not encrypted, so a lost or changed passphrase leaves them intact. The server refuses to start without a valid passphrase. Keep a copy of `.env` with your backups.

If the passphrase is lost or changed, first try to put the previous one back into `.env`, for example from the copy you keep with your backups, and run `docker compose up -d --force-recreate app`. If it cannot be restored, the server cannot decrypt the stored username and PIN of any bank login: each login shows `credentials: "unreadable"`, and every listing or sync of it ends with `credentialsUnreadable`. Save the username and PIN again, in the web app with Change login in the login's menu under Settings → Banks and sync, or with `PUT /api/bank-logins/:id/credentials`. The save also discards the stored FinTS session, because the new passphrase cannot decrypt it either. The next listing or sync then logs in as a new installation, and ING registers it as a new device; if ING asks for approval, follow [Approval](banking-and-sync.md#approval).

If a run can decrypt the username and PIN but not the stored FinTS session, it ends with `failed` and `sessionUnreadable`. Save the username and PIN again in the same way. A save keeps the stored session only when the username is the same as before and the server can still open the session; otherwise it discards the session.

A run that ends with `failed` and `sessionFormatUnknown` found a session that a newer version of the app saved, or a damaged one. Update the app first. If it is already current, save the username and PIN again: the save discards that session, and the next run logs in as a new installation, which ING registers as a new device. Like every save of the username and PIN, it also lifts an authentication halt, as described in [Authentication halt](banking-and-sync.md#authentication-halt).

After a passphrase change, the server can no longer decrypt the saved OIDC client secret, and OIDC is off until an admin enters the secret again: the sign-in options hide the OIDC button, `GET /api/auth/oidc/start` sends the browser back with `oidcNotConfigured`, and `POST /api/auth/oidc/link` answers `oidcNotConfigured`. `GET /api/admin/settings` then shows the client secret as not set (`"clientSecretSet": false`). To switch OIDC back on, an admin enters the client secret again under Administration → Instance settings, or saves the OIDC settings with `PUT /api/admin/settings` including `clientSecret`; a save without it answers `invalidRequest` and changes nothing.
