<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/fylgja-icon-dark.svg">
    <img src="docs/logo/fylgja-icon-light.svg" alt="Fylgja logo" width="96" height="96">
  </picture>
</p>

# Fylgja

## Summary

Fylgja is a personal finance app for ING Deutschland accounts. It reads your accounts and securities depots, on request or once a day, and shows your cash balance, net worth, spending, a forecast and your savings goals in one place. It differs from other finance apps in two ways: you host it yourself, and it reads ING directly over FinTS with read-only access instead of going through an account aggregation service.

- **Dashboard:** your cash balance with a projection to the month end, net worth, accounts, the payments coming up and recent transactions, on cards you can move, resize, delete and add.
- **Categories:** sort your bookings and see where the money goes, in five charts. Fylgja sorts new bookings by what you taught it.
- **Forecast:** net worth and cash for up to 36 months ahead, from your average spending, the monthly payments it recognises, planned events and your assumptions. A ready-trained model that runs on your server forecasts the cash of about the next six months, with a likely range.
- **Savings goals:** follow the balance of an account or the bookings you tag, and see what to save each month. Fylgja tags further bookings by those you tagged.
- **Sync:** press Sync now, or switch on automatic sync for a bank login, and the server reads it once a day at the time you choose. Both have completed against a real ING account.
- **Older history and other banks:** import ING's CSV exports, and enter the balances of banks the app cannot read by hand.
- **Several users:** everyone has their own data and can share an account or a depot. Sign-in works with a password or your own OpenID Connect provider.
- **Private:** your bookings stay in your own PostgreSQL database, and your ING username and PIN are encrypted with a passphrase you choose.

<p>
  <img src="docs/screenshots/dashboard.png" alt="The dashboard in light mode" width="49%">
  <img src="docs/screenshots/dashboard-dark.png" alt="The dashboard in dark mode" width="49%">
</p>

The dashboard in light and dark mode, with example data. The [screenshots](docs/screenshots/README.md) show every page.

The name is Old Norse: a fylgja (say FILG-ya) is a spirit that accompanies a person and is tied to their fortune.

## Installation

You need Docker with Compose 2.20 or later, or [rootless Podman](docs/deployment.md#first-start). Run every command from the repository root.

1. Create your private settings file. Git ignores `.env`; keep it on your machine:

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

2. Open `.env` in a text editor and set these values. Do not put quotes around a value or use `$` in it; [Settings in .env](docs/deployment.md#settings-in-env) has every setting and rule.
   - `DATABASE_PASSWORD`: a database password instead of `CHANGE_ME`.
   - `SESSION_KEY`: a passphrase of 20 to 1024 characters instead of `CHANGE_ME`.
   - `PUBLIC_URL`: the address of your [reverse proxy](docs/deployment.md#reverse-proxy). Delete the line if you use none.
3. Start the app with its PostgreSQL container. Compose downloads the published [app image](docs/deployment.md#images):

   ```sh
   docker compose up -d
   ```

4. Open the app in a browser right away and create the first admin on the setup page, because whoever completes the setup first becomes the admin. Use your `PUBLIC_URL`, or `http://localhost:8080` on the server itself if you set none.
5. Open Administration from the account menu and set the [FinTS product ID](docs/configuration.md), which bank access needs.

Compose publishes the server only on `127.0.0.1:8080`, so other machines reach it through your reverse proxy.

## Usage

| To do this | Open |
| --- | --- |
| Add your ING login, choose accounts and depots, sync, import a CSV export | Settings → Banks and sync, explained in [Banking and sync](docs/banking-and-sync.md) |
| Add a bank the app cannot read and enter its balances | Settings → Banks and sync → Add manual bank |
| Sort bookings into categories and tag them to a goal | Categories |
| Set assumptions and planned events, confirm or dismiss monthly payments | Forecast |
| Add a savings goal | Goals |
| Change your name, photo, language or password | Settings → Profile |
| Change the theme, the colour scheme and the display, export your bookings | Settings → Site settings |
| Manage users, registration, the forecast model and single sign-on | Administration in the account menu, for admins |
| Share an account, a depot or a manual account | Only through the API so far: [Sharing](docs/api.md#sharing) |

Everything the web app shows also comes from the JSON API under `/api/`, described in `backend/openapi/openapi.json` and the [API guide](docs/api.md).

When a sync fails, [Run results](docs/banking-and-sync.md#run-results) explains its result, and a [debug trace](docs/banking-and-sync.md#debug-trace) shows where it stopped.

### Guides

| Guide | Read it to |
| --- | --- |
| [Deployment](docs/deployment.md) | run the app: settings, updates, reverse proxy, your own PostgreSQL server, backups, checks of the models on your own data and the session passphrase |
| [App settings](docs/configuration.md) | change the FinTS product ID, registration, the forecast model and single sign-on in `config.yaml` |
| [Banking and sync](docs/banking-and-sync.md) | use a bank login, fix a failed sync and import a bank export |
| [API](docs/api.md) | write a client: conventions, routes, sharing, failure reasons and the typed TypeScript client |
| [Development](docs/development.md) | work on the code, run the tests and check the bank reader [without contacting ING](docs/development.md#offline-verifier) |
| [Frontend design guide](docs/frontend.md) | change the web app |
| [Architecture](docs/architecture.md) | find your way around the modules |

## Architecture

- **Bank reader:** the Bun backend reads account data through `lib-fints`. The ING transport and an offline simulator feed the same sync code, which reconciles overlapping reads and tracks the last complete checkpoint.
- **Database:** bookings, balances and sync state live in PostgreSQL, accessed through Drizzle ORM. The SQL migrations in `backend/drizzle` run on every start.
- **Server:** one container serves the JSON API and the web app on the same port. The web app is a mobile-first TanStack Start frontend, built from `frontend/`.
- **Automatic categories, goal tags and cash forecast:** the server starts small Python programs from `ml/`. Two learn from the categories and goal tags you set, and one asks the ready-trained model Chronos-3 mini how your balance is likely to go on. Your data stays on the server.
- **Deployment:** Docker Compose runs the server in one container and PostgreSQL in another, unless you use your own database server.
- **Settings:** what an admin changes lives in `config.yaml` on a volume of the app container.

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
| Machine learning | Python with scikit-learn for categories and goal tags, and the ready-trained Chronos-3 mini on PyTorch for the cash forecast, started by the server for each run | |

## License

[GNU Affero General Public License v3.0 or later](LICENSE) (AGPL-3.0-or-later) for the code of Fylgja.

- **`lib-fints`:** the [local patch](backend/patches/lib-fints@1.5.3.patch) modifies Robert Weber's `lib-fints` 1.5.3 and retains its [LGPL-2.1-or-later license](backend/patches/COPYING.lib-fints). Bun applies the patch on install: it requires an injected transport, keeps wire data out of error output, and preserves exact booking amounts.
- **Chronos-3 mini:** the app image contains this forecast model by Amazon under the Apache License 2.0. [Images](docs/deployment.md#images) names its source and revision.
- **Other third-party dependencies** retain their own licenses.
