<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/fylgja-icon-dark.svg">
    <img src="docs/logo/fylgja-icon-light.svg" alt="Fylgja logo" width="96" height="96">
  </picture>
</p>

# Fylgja

## Summary

A personal financial planner for ING Deutschland accounts. The backend has a read-only ING FinTS adapter and stores bookings, balances and sync state in PostgreSQL. An offline verifier runs the same reader against a simulated ING bank. A JSON API with users, sign-in and per-user access serves the saved data. Through the API, a user can also store an ING login, choose the accounts and depots to track and start a sync on request. With automatic sync switched on, the server also syncs each bank login once a day at the time set for it. Sync now and the daily sync have both completed against a real ING account. The same server serves a web app with first-run setup, sign-in, registration and Settings, where you manage your profile, your site settings, your ING logins with their automatic sync, and manual banks. The dashboard shows your cash balance with a projection to the month end, net worth, accounts, the payments coming up and recent transactions, and the categories page breaks spending down by category. The goals page tracks savings goals by the balance of an account or by the bookings you tag to them. The API also serves a forecast built from your average spending, the monthly payments it recognises, planned events and your assumptions, and the forecast page shows it. The name is Old Norse: a fylgja (say FILG-ya) is a spirit that accompanies a person and is tied to their fortune.

<p>
  <img src="docs/screenshots/dashboard.png" alt="The dashboard in light mode" width="49%">
  <img src="docs/screenshots/dashboard-dark.png" alt="The dashboard in dark mode" width="49%">
</p>

The dashboard in light and dark mode, with example data. The [screenshots](docs/screenshots/README.md) show every page.

## Installation

You need Docker with Compose 2.20 or later, or rootless Podman with `podman compose`; [Deployment](docs/deployment.md#docker) covers the Podman setup. Run every command from the repository root.

1. Create your private settings file. Git ignores `.env`; keep it on your machine:

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

2. Open `.env` in a text editor. Replace `CHANGE_ME` in `DATABASE_PASSWORD` with a database password and in `SESSION_KEY` with a passphrase of 20 to 1024 characters. Set `PUBLIC_URL` for your reverse proxy, or delete the line if you use none. `.env.example` leaves `TRUSTED_PROXY` out; add it only for a proxy address that no other client can connect from, as [Reverse proxy](docs/deployment.md#reverse-proxy) describes. Do not put quotes around a value or use `$` in it; [Deployment](docs/deployment.md#docker) lists every setting and the full rules for values.
3. Start the app with its PostgreSQL container. Compose downloads the published app image; [Images](docs/deployment.md#images) explains its tags, updates and building it yourself:

   ```sh
   docker compose up -d
   ```

4. Open the app in a browser right away and create the first admin on the setup page, because whoever completes the setup first becomes the admin. Use your `PUBLIC_URL`, or `http://localhost:8080` on the server itself if you set none.
5. Set the FinTS product ID, which bank access needs: open Administration from the account menu in the app. [App settings in config.yaml](docs/configuration.md) describes the setting.

The server listens only on `127.0.0.1:8080` and serves the web app and the API on that port. Other machines reach it through your [reverse proxy](docs/deployment.md#reverse-proxy). For your own PostgreSQL server, another host port, backups and the session passphrase, see [Deployment](docs/deployment.md). To work on the code, see [Development](docs/development.md) and, for the web app, the [Frontend design guide](docs/frontend.md).

## Usage

Open the app in a browser at your `PUBLIC_URL`, or at `http://localhost:8080` on the server itself if you set none. The web app covers setup, sign-in and registration, the Dashboard, Categories, Forecast and Goals pages, and under Settings your profile and password, the theme, colour scheme and other site settings, the CSV export, and your banks: ING logins with the accounts and depots to track, Sync now, automatic sync at a time you choose, and manual banks with their balances. The rest, such as sharing, works through the JSON API under `/api/`, which also serves everything the web app shows:

- Users, sign-in, registration and OIDC, with per-user data: [API](docs/api.md#users-and-sign-in).
- ING bank logins: store the username and PIN, list the accounts and depots, track them, start Sync now, switch on the daily automatic sync and import an account's CSV export from ING: [Banking and sync](docs/banking-and-sync.md).
- Net worth overview and history, cash balance, categories and spending, manual accounts, preferences and a CSV export of bookings: [API](docs/api.md#with-a-session).
- Sharing an account, a depot or a manual account with another user: [Sharing](docs/api.md#sharing).

`backend/openapi/openapi.json` describes every route; [API](docs/api.md) adds the conventions, the failure reasons and the typed TypeScript client.

To check the bank reader without contacting ING, run the offline verifier described in [Development](docs/development.md#offline-verifier). When a bank run fails and its reason does not explain why, start the server with `--debug` to print a FinTS trace of every bank run to its log, as described in [Debug trace](docs/banking-and-sync.md#debug-trace).

## Architecture

The Bun backend reads account data through `lib-fints`. Its opt-in ING transport and offline simulator feed the same sync code, which reconciles overlapping reads and tracks the last complete checkpoint. Bookings, balances and sync state live in PostgreSQL, accessed through Drizzle ORM; the SQL migrations in `backend/drizzle` run on every start. Docker Compose runs the API server in one container and PostgreSQL in another, unless you use your own server. The settings that an admin changes live in `config.yaml` on a volume of the app container. The API server also serves the web app, a mobile-first TanStack Start frontend built from `frontend/`, on the same port. A separate Python ML component is an option, not a plan yet. [Architecture](docs/architecture.md) describes the modules in detail for contributors.

### Tech stack

| Part | Used now | Planned |
| --- | --- | --- |
| Runtime and language | Bun, TypeScript (strict) | |
| HTTP API | Hono with zod validation | |
| Sign-in | Local accounts with argon2id (`Bun.password`), OIDC through `oauth4webapi`, sessions in PostgreSQL | |
| Banking | `lib-fints` with a local patch, FinTS/HBCI read access to ING | Further banks through the same connector |
| Database | PostgreSQL 18, Drizzle ORM and generated SQL migrations | |
| Frontend | TanStack Start, React, Tailwind CSS v4, shadcn/ui, typed API client (`hono/client`) | |
| Tooling | Biome (format and lint), Oxlint with the `@shadcn/lint` rules, `bun test`, Playwright, Nix flake with direnv | |
| Packaging and CI | Docker and rootless Podman with Compose, GitHub Actions, images on the GitHub Container Registry | |
| Machine learning | | Separate Python service, not decided |

## License

[GNU Affero General Public License v3.0 or later](LICENSE) (AGPL-3.0-or-later) for planner code. The [local `lib-fints` patch](backend/patches/lib-fints@1.5.3.patch) modifies Robert Weber’s `lib-fints` 1.5.3 and retains its [LGPL-2.1-or-later license](backend/patches/COPYING.lib-fints). Bun applies the patch on install: it requires an injected transport, keeps wire data out of error output, and preserves exact booking amounts. Other third-party dependencies retain their own licenses.
