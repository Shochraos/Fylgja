# Temporary command-line steps

The web app does not cover these steps yet, so they need `curl` or the command-line live check. Everything on this page is temporary: issue #43 removes these steps once the frontend owns configuration and sync.

## First admin and sign-in

Create the first admin right after the first start, as described in [Users and sign-in](api.md#users-and-sign-in). Replace the address with your `FINANCE_TRACKER_PUBLIC_URL`; without a public URL, use `http://localhost:8080` on the server itself. Run the commands in bash or zsh; the password prompt is hidden. Every request other than `GET` needs the `Content-Type` and `Origin` headers shown here, and the cookie jar keeps the session cookie between requests:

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

## Settings with curl

Signed in as an admin in the same bash session, with `URL` and `JAR` set, set the FinTS product ID and the scheduled sync. Replace `<product ID>` with your product ID:

```bash
curl -fsS -b "$JAR" -H 'Content-Type: application/json' -H "Origin: $URL" -X PUT -d '{"productId": "<product ID>", "sync": {"enabled": true, "time": "06:00"}}' "$URL/api/admin/settings"
curl -fsS -b "$JAR" "$URL/api/admin/settings"
```

The first command answers `204` without a body. The second shows the saved settings; it shows whether a client secret is set, but never the secret.

## Adding a bank login with curl

A bank login holds your ING username and PIN, as described in [Bank logins and Sync now](banking-and-sync.md#bank-logins-and-sync-now). The commands below continue the bash session from [First admin and sign-in](#first-admin-and-sign-in), with `URL` and `JAR` set. Both prompts are hidden:

```bash
printf 'ING username: ' && read -rs ING_USER && echo
printf 'ING PIN: ' && read -rs ING_PIN && echo
ING_USER="$ING_USER" ING_PIN="$ING_PIN" jq -n '{bank: "ing", label: "ING", username: env.ING_USER, pin: env.ING_PIN, sync: {enabled: false, time: "06:00"}}' | curl -fsS -b "$JAR" -H 'Content-Type: application/json' -H "Origin: $URL" --data-binary @- "$URL/api/bank-logins"
unset ING_USER ING_PIN
```

The answer is the new login. `sync` sets its automatic sync; set `enabled` to `true` to have the scheduled sync read it. Keep its `id`, for example as `LOGIN=<id>`. Then list the login, read the result and track an account:

```bash
JSON=(-H 'Content-Type: application/json' -H "Origin: $URL")
curl -fsS -b "$JAR" "${JSON[@]}" -X POST "$URL/api/bank-logins/$LOGIN/listing"
curl -fsS -b "$JAR" "$URL/api/bank-logins/$LOGIN"
curl -fsS -b "$JAR" "$URL/api/bank-logins/$LOGIN/listing"
curl -fsS -b "$JAR" "${JSON[@]}" -d '{"iban": "DE…", "displayName": "Giro"}' "$URL/api/bank-logins/$LOGIN/accounts"
```

Replace `DE…` with an IBAN from the listing. If the listing shows no `bankKind` for the account, also send `"kind"` with `checking`, `savings` or `creditCard`. Start Sync now with `curl -fsS -b "$JAR" "${JSON[@]}" -X POST "$URL/api/bank-logins/$LOGIN/sync"` and poll the login the same way.

## Live check

The live check has six commands: `read`, `accounts`, `depot`, `import`, `reset-auth` and `recover`. Its messages name only the command. With Docker, run a command inside the running app container as `docker compose exec -it app live-check <command>`. While the server is stopped, run it in a one-off container as `docker compose run --rm -it --entrypoint live-check app <command>`. In the development shell, run it from `backend/` as `bun run live-check <command>`; it reads the same variables from your environment as Docker reads from `.env`, and the product ID from the file named by `FINANCE_TRACKER_CONFIG_FILE`.

### Settings in .env

The live check reads these lines from `.env`, in addition to the [settings of the app](deployment.md#docker):

- `FINANCE_TRACKER_ACCOUNTS` lists the ING accounts to read, as `name=IBAN` entries separated by commas, for example `my-giro=DE…,my-extra=DE…`. It takes 1 to 10 entries. Each name is a stable local name for that account; keep it unchanged once any command has used it, and use each name and each IBAN only once. Each IBAN must be an ING IBAN, such as a Girokonto or an Extra-Konto; the live check verifies the ING bank code and checksum before it asks for anything. Run the [`accounts` command](#running-the-live-check) to see which accounts your login can read.
- An older `.env` with `FINANCE_TRACKER_ACCOUNT_KEY` and `FINANCE_TRACKER_IBAN` still works and is read as a list with one entry. Set either `FINANCE_TRACKER_ACCOUNTS` or that pair, not both. When you switch to `FINANCE_TRACKER_ACCOUNTS`, use your old `FINANCE_TRACKER_ACCOUNT_KEY` value, exactly as written, as the name of that account. A new name for an IBAN that the database already knows, from any earlier command, is refused with `failed (accountKeyMismatch)`.
- `FINANCE_TRACKER_DEPOTS` lists the ING securities depots for the [`depot` command](#depots) as `name=depot number` entries. Delete the line if you have no depot; the other commands do not need it.

### Running the live check

The live check reads one closed period from every configured ING account with one login and saves the bookings and the booked balance of each account to the database. Run it by hand in a terminal on your own machine. `read`, `accounts` and `depot` ask for your ING username and PIN at hidden prompts, so they need an interactive terminal: always pass `-it` to `docker compose exec` or `docker compose run`. They refuse to read from pipes, files or CI, or whenever the `CI` variable is set. `import`, `reset-auth` and `recover` never prompt or contact ING. CI never runs `read`, `accounts` or `depot`; it only imports a synthetic file.

Each bank login, and every account and depot read with it, belongs to one user of the app. Before the first admin exists, the live check saves data without an owner, and the [setup](api.md#users-and-sign-in) gives it to the first admin. Once users exist, every command needs `--owner=USERNAME` while the bank login has no owner, for example on a new database where the setup ran before the first live check. The flag names the user who becomes the owner, for example `docker compose exec -it app live-check accounts --owner=alice`. Without it, the command stops before it saves anything and prints `This bank login has no owner yet. Run the command again with --owner=<username> to make that user its owner.` If the user does not exist or is disabled, or no user exists yet, it prints `--owner must name an existing, enabled user. Nothing was saved.` Once the login has an owner, the flag is ignored; it never moves a login to another user.

`accounts` logs in and lists the accounts that ING shows for your login, without reading bookings or balances. It needs the FinTS product ID in [`config.yaml`](configuration.md); configured accounts are optional. It prints one line per account in ING's order, for example:

```text
account 1: type=CheckingAccount currency=EUR iban=listed statements=yes balance=yes depot=no supported=yes configured=my-giro
```

`type` is the account category that ING states, or `absent`. `currency` is `EUR`, `other` or `absent`. `iban` is `listed` when ING lists the IBAN with the account, `sepa` when ING returned it on request, and `absent` otherwise. `statements`, `balance` and `depot` say whether ING lists statement, balance and securities orders for the account. `supported` says whether `read` can read it. `configured` is the name from `FINANCE_TRACKER_ACCOUNTS` whose IBAN matches, the name from `FINANCE_TRACKER_DEPOTS` whose depot number matches, or `no`. The lines use only these fixed labels and your own account names: they never show your login, IBAN, account number, account holder, product name or amounts. After the list it prints `Saved the FinTS session.`

### Depots

`depot` reads the holdings of your ING securities depots (Depot) with the same login and saves each complete read as a snapshot in the database, apart from the bookings. Earlier snapshots stay. It needs `FINANCE_TRACKER_DEPOTS` in `.env`: the depots to read, as `name=depot number` entries separated by commas, for example `my-depot=1234567890`. It takes 1 to 10 entries. Each name is a stable local name for that depot; keep it unchanged once `depot` has used it, and use it for no account in `FINANCE_TRACKER_ACCOUNTS`. The depot number has up to 10 digits; the ING app shows it with your depot. `accounts` marks the entry of a depot with `depot=yes` and, once the depot number in `FINANCE_TRACKER_DEPOTS` matches it, with `configured=` and your depot name, but never shows its number. Run `accounts` after adding the depot to check the number before the first `depot`: your depot name must appear on the line with `type=SecuritiesAccount` and `depot=yes`. `read` and `accounts` work without `FINANCE_TRACKER_DEPOTS`, and `depot` works without configured accounts. Run it as:

```sh
docker compose exec -it app live-check depot
```

It reads the depots in the order of `FINANCE_TRACKER_DEPOTS` and prints one line per depot, starting with its name, for example `my-depot: complete: 4 holdings on 2026-01-30.` with the number of holdings and the date of ING's statement. After the lines it prints `Saved to the database.` if at least one depot was saved. A depot that fails prints its result and reason like `read`, for example `my-depot: incomplete (depotInvalid)`. If one depot fails for a reason that concerns only that depot, such as a depot that ING does not list for your login or a statement that fails the checks, nothing is saved for that depot and the command continues with the next one. If the login is refused, approval is required, or the connection to ING fails, it stops, and every remaining depot prints `not read`. If the login is already halted, busy or waiting for `recover`, `depot` prints one line without depot names and reads nothing. If saving a depot fails, it prints `deliveryFailed` and `Saving that depot failed. Nothing was saved for it.` The command exits successfully only when every depot was saved. It never prints your login, depot number, securities, quantities, prices or amounts. A depot read never moves the checkpoint of an account. If you have no depot, delete the `FINANCE_TRACKER_DEPOTS` line from `.env`. An invalid depot list stops every command, not only `depot`, until you fix it, like an invalid account list. If a depot ends with `depotInvalid` or `depotIncomplete`, run `depot --diagnose` once, as described under [Diagnostics](#diagnostics).

### Import of bookings.json

If you used the earlier file-based version, import its `bookings.json` once before your first read in the database, so that the saved bookings keep their IDs. The import sets the checkpoint to the date of the last booking in the file, not to the end of your last read. The earlier FinTS session is not imported: the first read in Docker logs in as a new installation, and ING registers it as a new device. Mount the file read-only into a one-off container and pass its path inside the container:

```sh
FILE="$HOME/.local/state/finance-tracker/ing-live/bookings.json"
COPY="$(mktemp -d)"
install -m 644 "$FILE" "$COPY/bookings.json" && docker compose run --rm -it --entrypoint live-check -v "$COPY/bookings.json:/import/bookings.json:ro" app import --file=/import/bookings.json
rm -r "$COPY"
```

Set `FILE` to the absolute path of your file. The earlier version saved the file readable only by you, so the commands copy it into a new private temporary directory and make the copy readable. The container's own user can then read it on Docker and Podman, while the private directory keeps it from other users of this machine. On hosts with SELinux enforcing, such as Fedora, change `:ro` to `:ro,Z` so the container may read the copy. `install` stops with an error if the path is wrong, before the container starts. `rm -r` removes the copy afterwards. The command prints how many bookings were new and how many were already saved, followed by `Start the next read on or before YYYY-MM-DD.` with the checkpoint date. Start your next `read` with `--from` on or before that date; a later start returns `incomplete` with `windowSkipsCheckpoint`. It refuses a file whose account key is not configured, whose saved account has another IBAN, that has bookings after the saved checkpoint, or that disagrees with bookings already saved, and then imports nothing. Running the same import again adds nothing. The import writes no closing balance, so `GET /api/overview`, `GET /api/net-worth/history` and `GET /api/cash-balance` do not use the file's balance, and days that only the import covers answer `null` there; those figures start with your first read.

### Reading accounts

Run the first-run safety step with a closed window within the last 90 days, counting today, so `--from` is at most 89 days before today, replacing both dates with real ones (`--from` on or before `--to`, both before today). Wait for the `ING username:` prompt and type a dummy username such as `test`. At the `ING PIN:` prompt type a few dummy characters and press Ctrl-C. Do not enter your real PIN until both of these happened: the command printed `Cancelled. Nothing was sent to ING.`, and nothing you typed appeared on screen.

```sh
docker compose exec -it app live-check read --from=YYYY-MM-DD --to=YYYY-MM-DD
```

Then run the same command again and enter both real values. It reads the configured accounts in the order of `FINANCE_TRACKER_ACCOUNTS` and prints one line per account, starting with the account's name, for example `my-giro: complete: 12 bookings from 2026-01-01 to 2026-01-31, 3 new, 2 pending.` After the lines it prints `Saved to the database.` if at least one account completed. If one account fails for a reason that concerns only that account, such as an unsupported account, a statement that does not reconcile or a statement the banking library cannot read, the command continues with the next account; that account's checkpoint stays where it was. If the login is refused, approval is required, or the connection to ING fails, it stops, and every remaining account prints `not read`. If the login is already halted, busy or waiting for `recover`, `read` prints one line without account names and reads nothing. The command exits successfully only when every account completed. It never prints your login, IBAN, amounts or booking text. Compare the saved bookings and the booked balance with online banking.

Pending entries (Vormerkposten) are payments that ING has noted for the account but not yet booked. If ING sends them with the statement, the result line counts them as `pending`. Each complete read replaces the saved pending entries of that account, also when ING sends none. They are saved apart from the bookings, never count toward the bookings or the booked balance, and do not move the checkpoint. `import` leaves saved pending entries untouched.

### Overlapping reads and refusals

To check an overlapping read, wait for a new booking and for its booking day to close. Then read a window that overlaps the previous one and ends on or after that day. That account should report 1 new. Run the same window again. Every account should report 0 new.

If ING asks for approval, the command stops without submitting anything. If the login is refused, it halts authentication for the login, which covers every configured account. Check your login in online banking, then run `reset-auth`. Neither `reset-auth` nor `recover` contacts ING.

### Diagnostics

If an account ends with `pendingInvalid` or `pendingIncomplete`, ING's list of pending entries for that account was damaged or incomplete. Nothing was saved for that account and its checkpoint did not move. Read again later. If it repeats, run the read once with `--diagnose` as described below. For these two reasons the trace shows the exchanges with ING, a `failed check:` line when a pending-summary check failed, and no `failed stage:` line.

If the banking library itself cannot read ING's statement or its list of pending entries, the account ends with `statementUnreadable` instead. Nothing is saved for that account and its checkpoint did not move, and the command continues with the next account. With `--diagnose`, the `failed stage:` line then names an `mt940` or `mt942` label, `camt` or `camtPending`, as described below.

If a read fails and the reason does not explain why, do not retry right away. A login refusal that the command cannot match to its request can end as `failed (replyUncorrelated)` without halting authentication, so the next run logs in again. First confirm in online banking that your account is not locked and that your username and PIN are correct. Then run the same `read` command once more with `--diagnose` added after the dates. This is a real login attempt. After the usual result lines it prints one trace for the whole run, with one line per exchange with ING and, if a reply-correlation or pending-summary check failed, the name of that check. When the command checks the selected account, it also prints an `account` line: the account type as a category (for example `CheckingAccount`, or `absent` if ING does not state one), `typeRule=ok` or `typeRule=unsupported` for whether this program reads that type of account (a savings account, or an account whose type ING does not state, needs the balance and statement orders listed), whether the IBAN, currency, bank and account number matched, and whether ING lists the balance and statement orders for the account. If an account ends with `unexpectedError` or `statementUnreadable`, the trace shows a `failed stage:` line after that account's exchanges with ING, followed by an `mt940` line when ING's statement layout was not accepted, or by an `mt942` line when the layout of its MT942 list of pending entries was not accepted. The `failed stage:` line names the last step the read had started (`synchronization`, `discovery`, `statement` or `balance`) and a fixed label for where the error came from, for example `mt940Frame` when ING's statement layout was not accepted, `library` for the banking library or `reader` for this program. For the list of pending entries that the banking library did not accept, the label is `mt942Frame`, `mt942Statement`, `mt942Field` or `mt942Other` for ING's MT942 layout, or `camtPending` for its camt format. After `mt940Frame` it prints one more line starting with `mt940`, and after `mt942Frame` one starting with `mt942`: the statement and line number in ING's statement data or MT942 pending data where the layout check stopped, the total line count, the rule that failed (for `mt942` this can be `floor`), the kind of that line and of the line before it (a field tag such as `:86:`, or `blank`, `dash`, `dashText`, `colonText`, `text` or `none`) and the kind of line endings. If a text line itself starts like a field tag, that prefix of up to 5 characters can appear, but never values, amounts or other text; a value it cannot confirm is shown as `unknown`. Apart from the check names, the `account` line, the `failed stage:` line and the `mt940` and `mt942` lines, which use only fixed labels, tag-like prefixes and line counts, the trace shows only the message structure and numeric ING codes. It never shows your login, IBAN, account number, amounts, booking text, the amounts or text of pending entries, ING's answer texts or error messages. Use it for one run, not routinely.

`depot --diagnose` prints the same trace as `read --diagnose` after the result lines. It adds an `mt535` line only when the layout check of ING's securities statement (MT535) stopped, which ends that depot with `depotInvalid` or `depotIncomplete`. The line follows that depot's exchanges with ING, so with several depots it can stand in the middle of the trace, once for each depot whose layout check stopped. A depot that ends with one of these reasons for another cause, such as a total that does not add up, a value in a currency other than euro or a statement date in the future, gets no `mt535` line. Running `--diagnose` again then shows nothing more. The line has this form:
`mt535 line=<n> of=<n> expected=<rule> kind=<line kind> previous=<line kind> endings=<endings>`
It names the line number where the check stopped, the total line count, the rule that failed (`genl`, `sequence`, `page`, `safekeeping`, `date`, `holding`, `quantity`, `price`, `value`, `total`, `text` or `end`), the kind of that line and of the line before it (a field tag such as `:16S:`, or `blank`, `dash`, `dashText`, `colonText`, `text` or `none`) and the kind of line endings (`crlf`, `lf`, `cr`, `mixed` or `none`). If a text line itself starts like a field tag, that prefix of up to 5 characters can appear as its kind, but never values or other text; a value it cannot confirm is shown as `unknown`. It discloses only these line numbers, fixed labels and tag-like prefixes: never your depot number, securities, ISINs, quantities, prices, amounts or ING's statement text.

### Interrupted runs

`busy` means another live check is using the same login. The authentication halt and the saved FinTS session belong to the login, not to a single account, so they apply to every account read with it. If a `read`, `accounts` or `depot` run stopped without finishing, for example because the container was killed, the next command returns `recoveryRequired` with `interruptedRun` for the whole login, even if only one account was being read. Run `recover`. `Recovered.` means every unfinished run of the login's accounts was closed, the previous checkpoints still apply and authentication is halted for the login. Then run `reset-auth`, which lifts the halt for the login, before the next read. Do not delete rows from the database to force a retry.

`failed (stateUnreadable)` means the saved bookings or checkpoint could not be read. Nothing was changed. If it repeats, restore the database from your latest backup, as described in [Backups](deployment.md#backups). The next read must start on or before the restored checkpoint, so use a backup whose checkpoints are at most 89 days before today.

### Lost or changed session passphrase

If the passphrase is lost or changed after a read, the stored session can no longer be decrypted. `read`, `accounts` and `import` then end with `failed (sessionUnreadable)`. Your bookings, balances and checkpoint are not encrypted and stay intact. First try to put the previous passphrase back into `.env`, for example from the copy you keep with your backups. If the previous passphrase cannot be restored, put a new passphrase into `.env` and run `reset-auth`, then try again. Here, `reset-auth` clears the stored session and any login halt, and nothing else. When the session can be decrypted and no login halt is set, it changes nothing. The next read logs in as a new installation, and ING registers it as a new device.

`failed (sessionFormatUnknown)` means a newer version of the app saved the session or the stored session is damaged. Plain `reset-auth` refuses to discard it. Update the app first. If it is already current, run `reset-auth --discard-session`. It discards any stored session and any login halt, and keeps your bookings, balances and checkpoint. The next read logs in as a new installation, and ING registers it as a new device.
