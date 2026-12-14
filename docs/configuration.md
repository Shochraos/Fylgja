# App settings in config.yaml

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

## Keys

Every key must be present:

- `version` is the format of the file. Only `1` exists.
- `sync.enabled` switches the [scheduled sync](banking-and-sync.md#scheduled-sync) on (`true`) or off (`false`). `sync.time` is its daily time as `HH:MM`, two digits each, in 24-hour Europe/Berlin time.
- `fints.productId` is the application's registered FinTS product ID: 1 to 25 letters, digits, `_` or `-`, or `null`. While `fints.productId` is `null`, the server still starts, but every listing or sync of a login with stored credentials ends with `bankAccessUnconfigured` and sends nothing to ING. The [live check](temporary-cli.md#live-check) uses only this key, and only for `read`, `accounts` and `depot`. For these three it still checks the whole file and stops with the same message as the server if the file is invalid. Without a product ID, or before the app has created the file, they stop with `Set the FinTS product ID first: start the app once, then set productId through PUT /api/admin/settings.`
- `registration.open` says whether anyone who can reach the app may [register](api.md#users-and-sign-in).
- `oidc` is `null` or the OIDC provider with `issuer`, `clientId`, `label` and `clientSecret`. The server encrypts `clientSecret` with the [session passphrase](deployment.md#the-session-passphrase) before it writes it, so set OIDC only through the API.

## Changing settings

An admin shows the settings with `GET /api/admin/settings` and changes them with `PUT /api/admin/settings`; the [API guide](api.md#admin-only) lists the fields. The server checks every part of a change first and then writes the file once: it writes a new file next to the old one and renames it over `config.yaml`, so a failed or interrupted write leaves the old file complete. A change with one invalid part changes nothing. A change applies without a restart: the next listing or sync uses the new product ID, and the scheduled sync plans its next pass at the new time. If the file cannot be written, the answer is `settingsWriteFailed` and nothing changes. Until the web app has a settings page for them, [Temporary command-line steps](temporary-cli.md#settings-with-curl) shows how to set the product ID and the sync with `curl`.

## Editing by hand

You can also edit the file by hand. The server reads it only when it starts, so a hand edit applies at the next start. A change through the API rewrites the whole file from the settings the server holds and overwrites a hand edit made while it runs. That rewrite also drops comments. The file must be a regular file. The server follows a symbolic link when it reads, but the first change through the API replaces the link with a regular file, and the link's old target keeps its old content. If a key appears twice, the server does not notice and uses the last one. Under Compose the file is inside the volume. Stop the app with `docker compose stop app`, copy the file out with the `config.yaml` backup command from [Backups](deployment.md#backups), edit `config-backup.yaml`, copy it back with the `config.yaml` restore command from the same section, and start the app with `docker compose up -d`.

## Start errors

At every start the server checks the whole file. Any problem stops it with exit code 2 and one of these messages, which never show a value from the file:

- `Could not read config.yaml. It must be a regular UTF-8 file of at most 64 KiB that the app can read.`
- `Could not create config.yaml. The app needs write access to its directory.` The directory must be writable by the container user `bun`; the `config` volume is.
- `config.yaml is not valid YAML with settings at the top level.`
- `config.yaml contains a setting the app does not know. Remove it.` The message does not name the setting.
- `config.yaml has a version this app does not support.` An empty `version:` counts as an unsupported version.
- `config.yaml: sync.time is missing or has an invalid value.` names the key, here `sync.time`.

An OIDC client secret that the current passphrase cannot decrypt does not stop the server; OIDC is then off until an admin saves the secret again.
