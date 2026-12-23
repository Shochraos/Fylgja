# App settings in config.yaml

`config.yaml` holds the settings that an admin changes: the FinTS product ID, registration, the model for the cash forecast and OIDC. The settings that the server needs to start are in [`.env`](deployment.md#settings-in-env).

- **Under Compose** the file is `/config/config.yaml` in the `config` volume, which Compose names after the project, for example `fylgja_config`.
- **Another place:** `CONFIG_FILE` sets another full path. Compose does not need it.

When the file does not exist, the server writes this default on its first start:

```yaml
version: 1
fints:
  productId: null
registration:
  open: false
forecast:
  model: true
oidc: null
```

## Keys

Every key must be present, with one exception: the whole `forecast` section may be missing. The file then counts as `model: true`, because release 1.1 wrote no such section.

| Key | Values | Meaning |
| --- | --- | --- |
| `version` | `1` | The format of the file. Only `1` exists. |
| `fints.productId` | 1 to 25 letters, digits, `_` or `-`, or `null` | The application's registered FinTS product ID. While it is `null`, the server still starts, but every listing or sync of a login with stored credentials ends with `bankAccessUnconfigured` and sends nothing to ING. |
| `registration.open` | `true` or `false` | Whether anyone who can reach the app may [register](api.md#registration). |
| `forecast.model` | `true` or `false` | Whether the ready-trained model forecasts the cash of all users, as [Cash forecast](api.md#cash-forecast) describes. With `false` it never runs, and everyone gets the averages. |
| `oidc` | `null`, or a provider with `issuer`, `clientId`, `label` and `clientSecret` | The OIDC provider for [sign-in](api.md#oidc). The server encrypts `clientSecret` with the [session passphrase](deployment.md#the-session-passphrase) before it writes it, so set OIDC only under Administration or through the API. |

## Change a setting

- **In the app:** open Administration → Instance settings from the account menu.
- **Through the API:** an admin reads the settings with `GET /api/admin/settings` and changes them with `PUT /api/admin/settings`. The [API guide](api.md#admin-only) lists the fields.

How the server saves a change:

- It checks every part first. A change with one invalid part changes nothing.
- It writes a new file next to the old one and renames it over `config.yaml`, so a failed or interrupted write leaves the old file complete.
- The change applies without a restart: the next listing or sync uses the new product ID, and the next forecast follows the switch of the model.
- If the file cannot be written, the answer is `settingsWriteFailed` and nothing changes.

## Edit the file by hand

Under Compose the file is inside the volume, so you copy it out and back:

1. Stop the app with `docker compose stop app`. A change through the API rewrites the whole file from the settings the server holds, so it would overwrite an edit made while the server runs.
2. Copy the file out with the `config.yaml` command from [Back up](deployment.md#back-up).
3. Edit `config-backup.yaml`.
4. Copy it back with the `config.yaml` command from [Restore](deployment.md#restore).
5. Start the app with `docker compose up -d`. The server reads the file only when it starts.

What the server does with the file:

- **Comments** are lost with the next change through the API.
- **A key that appears twice** goes unnoticed, and the last one counts.
- **A symbolic link** is followed when the server reads. The first change through the API replaces the link with a regular file, and the link's old target keeps its old content. What it reads must be a regular file.

## Start errors

At every start the server checks the whole file. Any problem stops it with exit code 2 and one of these messages, which never show a value from the file:

| Message | Notes |
| --- | --- |
| `Could not read config.yaml. It must be a regular UTF-8 file of at most 64 KiB that the app can read.` | Also appears when you [run the container as another user](deployment.md#run-as-another-user) but keep the `config` volume, which only the image's default user `bun` can open. |
| `Could not create config.yaml. The app needs write access to its directory.` | The user the container runs as must be able to write to the directory. The `config` volume is for the default user `bun`. |
| `config.yaml is not valid YAML with settings at the top level.` | |
| `config.yaml contains a setting the app does not know. Remove it.` | The message does not name the setting. It also appears when an older version of the app reads a file that a newer one wrote. Release 1.1, for example, does not know `forecast`. |
| `config.yaml has a version this app does not support.` | An empty `version:` counts as an unsupported version. |
| `config.yaml: fints.productId is missing or has an invalid value.` | Names the key, here `fints.productId`. |

An OIDC client secret that the current passphrase cannot decrypt does not stop the server. OIDC is then off until an admin [saves the secret again](deployment.md#if-the-passphrase-is-lost-or-changed).
