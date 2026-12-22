# Banking and sync

This guide covers bank logins, Sync now, the scheduled sync, how a sync saves what it reads and how to import your bank's export files. The routes themselves are listed in the [API guide](api.md#with-a-session).

## Bank logins and Sync now

A bank login holds your ING username and PIN so that the server can read your accounts when you ask. Only you can see, use or change your bank logins; admins cannot.

Each bank login also has its own automatic sync, shown as `"sync": { "enabled", "time" }`: `enabled` is off by default, and `time` is a daily time `HH:MM` in Europe/Berlin time, by default `06:00`. Send `sync` with both fields when you add the login, or change either field later with `PATCH /api/bank-logins/:id`, for example `{ "sync": { "enabled": true } }`. The [scheduled sync](#scheduled-sync) leaves out a login whose automatic sync is off.

`POST /api/bank-logins` adds a bank login and answers with it. Saving checks only the form of the username and PIN and never contacts ING. The server encrypts both with `SESSION_KEY`, bound to this login, and no answer, log line or error ever contains them; the login shows only whether they are `stored`, `missing` or `unreadable`. You cannot store the same ING username in two of your bank logins (`loginDuplicate`), because two logins with one access would log in twice with a wrong PIN.

Next, ask the server to list what ING shows for the login with `POST /api/bank-logins/:id/listing`, and track the accounts and depots you want. `POST` starts a run in the background and answers `202` at once; poll `GET /api/bank-logins/:id` every few seconds until `run` is `null`, then read `lastRun`.

Tracking takes only entries of the last listing that the app can read. If the listing shows no `bankKind` for the account, also send `kind` with `checking`, `savings` or `creditCard`.

Sync now is `POST /api/bank-logins/:id/sync`, polled the same way. It reads every tracked account of the login, each from its checkpoint day to yesterday, or from 88 days before today for an account without a checkpoint, and then every tracked depot. Each account keeps its own checkpoint. When `run` is `null` again, `lastRun.result` is one of these:

| Result | Meaning |
| --- | --- |
| `complete` | Every tracked account and depot was read and saved. |
| `partial` | Some accounts or depots failed for a reason that concerns only them, and the others were saved. `lastResult` and `lastReason` of each account and depot show which; `GET /api/accounts/:id/runs` shows the history of an account. |
| `actionRequired` | ING asked for approval. Nothing was submitted, and the login shows `approvalNeededSince`. |
| `authHalted` | ING refused the login in this run, or the login was already halted, in which case nothing was sent. Either way the login shows `authHalted: true`. |
| `recoveryRequired` | An earlier run of the login was interrupted, so nothing was sent. The login shows `interrupted: true`. |
| `busy` | Another change held the lock of the login or of one of its accounts. Try again in a moment. |
| `failed` | The run stopped for a reason that concerns the whole login, such as a lost connection to ING; `reason` names it. |
| `credentialsMissing` | No username and PIN are stored for the login. Nothing was sent. |
| `credentialsUnreadable` | The stored username and PIN cannot be decrypted, for example after a change of the session passphrase. Nothing was sent; save them again. |
| `bankAccessUnconfigured` | No FinTS product ID is set in `config.yaml`. Nothing was sent. |

`lastRun.reason` is one of the fixed codes from [Sync diagnostics](#sync-diagnostics), or `null`. A listing ends with the same results, except `partial`. A second start while a run of the same login is in progress answers `runInProgress`.

A sync that ends `complete` or `partial` also tags the payments that belong to your savings goals, before the run shows as finished: [Automatic goal tags](api.md#automatic-goal-tags).

### Online banking sign-in every 90 days

ING requires you to sign in to ING online banking (ing.de or the ING app) at least every 90 days. Otherwise ING refuses the FinTS sign-in; the app treats that refusal like a wrong PIN and halts the login (`authHalted`). ING never asks for a TAN when the app reads. The app cannot see when you sign in at ING, so it counts 90 days from the last time you saved the username and PIN or pressed Done, and shows the result in `webSignIn`: `confirmedAt` is that time, `dueAt` is 90 days later, and `status` is `unknown` (no time recorded), `ok`, `dueSoon` (from 7 days before `dueAt`) or `overdue` (from `dueAt` on). Treat `dueSoon` as the warning: sign in to ING online banking or the ING app once, then press Done with `POST /api/bank-logins/:id/web-sign-in`. Done needs no body; it records the current time, restarts the 90 days, lifts an authentication halt and answers `200` with the login. The stored username and PIN stay as they are, so you never need to enter them again for this. Done answers `runInProgress` while a run of the login is in progress and `syncRunning` while another change uses the login.

### Approval

If ING ever asks for approval, the run stops with `actionRequired`, nothing is submitted, and the login shows the time in `approvalNeededSince`. The app cannot approve. Log in to ING online banking or the ING app once and confirm what it asks for, then start Sync now again. The next listing or sync that ends with `complete` or `partial` clears `approvalNeededSince`; Done does not clear it.

### Authentication halt

If ING refuses the login, the run ends with `authHalted` and the server never tries this login again by itself, because ING locks your online access after repeated wrong PINs. The usual causes are a wrong PIN and the 90-day rule above. Sign in to ING online banking at ing.de with the same username and PIN first. If that works, press Done with `POST /api/bank-logins/:id/web-sign-in`. If ING says the PIN is wrong, save the correct username and PIN with `PUT /api/bank-logins/:id/credentials`. Either way the halt is lifted; saving lifts it even with unchanged values, and it also restarts the 90 days. Start Sync now after that. The app cannot tell a wrong PIN from the 90-day lockout, because ING may refuse both alike. So check at ing.de before you press Done: Done after a wrong PIN costs one more failed sign-in at ING.

One kind of refusal does not halt the login: an answer that the app cannot match to the login message it sent ends the run with `replyUncorrelated`, and the scheduled sync signs in again on the next day. If a login shows that reason, check at ing.de that your access is not locked before the next pass.

### Interrupted runs

If the server stops in the middle of a run, for example because the container was killed or the 30-second wait at stop ran out, the login shows `interrupted: true` and every further run ends with `recoveryRequired`. A run of this server never shows as interrupted while it is in progress. Run `POST /api/bank-logins/:id/recover`. It answers `{ "result": "recovered" }` once it has closed the unfinished run, or `{ "result": "notNeeded" }` if there was nothing to close. The checkpoints from before the run still apply. After `recovered`, the login is halted. Before the next run, sign in to ING online banking at ing.de and press Done with `POST /api/bank-logins/:id/web-sign-in`, or save the username and PIN again with `PUT /api/bank-logins/:id/credentials`. It answers `runInProgress` while a run of the login is in progress, `syncRunning` while another change uses the login, and `recoveryFailed` if the run could not be closed. Do not delete rows from the database to force a retry. `stateUnreadable` means that the saved bookings or checkpoint could not be read; nothing was changed. If runs keep ending with `failed` and `stateUnreadable`, restore the database from a backup whose checkpoints are at most 88 days before today, as described in [Backups](deployment.md#backups).

### Scheduled sync

Besides Sync now, the server syncs each bank login by itself once a day at that login's own time while its [automatic sync](#bank-logins-and-sync-now) is on. Only the holder switches it on or changes its time; a new login starts with it off. Each run is exactly like Sync now, and each result appears in that login's `lastRun`. The scheduled sync leaves out a login whose automatic sync is off, a login without stored username and PIN, without a tracked account or depot, with `authHalted: true` or `approvalNeededSince` and a login held by a disabled user. So a halted login stays untouched until you press Done or save the username and PIN. A login that shows `interrupted: true`, or whose username and PIN are `unreadable`, never reaches ING either: it is left out, or its run ends at once with `recoveryRequired` or `credentialsUnreadable`. It also leaves out a login whose run is still in progress, and a login whose `webSignIn.status` is `overdue`, because ING would probably refuse that sign-in and halt the login. Sync now still runs an overdue login when you start it.

Every minute the server looks at the logins it may sync and puts each login whose time has come since its last look into one queue. It starts the queued logins one after the other and waits for each run to end before it starts the next, so logins with the same time run in turn. Before each start it checks the login again: a login that was halted, whose holder was disabled, or whose automatic sync was switched off while it waited is not started. If a waiting login's time is changed, it keeps its place in the queue when the new time comes while it still waits, and also when the new time lies between its old time and the server's last look; any other new time removes it from the queue, and it is queued again when that time comes. A run that has already started finishes.

On the day the clocks go forward, a time inside the skipped hour runs at 03:00; on the day they go back, a repeated time runs once. A time missed while the server was stopped does not run when the server starts again; the login runs at its next time. Each account is read from its checkpoint, so that run also reads the missed days. If the server cannot read its bank logins from the database, it prints `Scheduled sync failed.` once, not every minute, and tries again at the next minute. Once the database answers again, it starts every login whose time passed since its last successful look, at most 24 hours back, so a short outage delays a login instead of skipping it for the day. Logins already in the queue stay there. A login runs at most once for each of its daily times.

When the queue runs empty, the server prints one line with counts only, such as `Scheduled sync: 1 started, 0 skipped.`, which `docker compose logs app` shows; minutes in which no login is due print nothing. `skipped` counts the logins whose web sign-in is overdue and those busy with another run or change when their turn came. If the server stops, or cannot check the next login, before the queue runs empty, it prints the counts so far, in the second case followed by `Scheduled sync failed.` When the server stops, it starts no further login. To stop the scheduled sync of a login, switch its automatic sync off with `PATCH /api/bank-logins/:id` and `{ "sync": { "enabled": false } }`; its runs then start only on request.

### Deleting a bank login

`DELETE /api/bank-logins/:id` deletes the login, its username and PIN, its last listing, every depot tracked under it and every account tracked under it that no other user co-owns, with all their bookings, balances, runs and snapshots. An account that another user co-owns stays with that user, with its history but without a bank login, as described in [Sharing](api.md#sharing). This cannot be undone, so make a [backup](deployment.md#backups) first if you might need the history. It answers `runInProgress` while a run of the login is in progress and `syncRunning` while another change uses it. To stop tracking a single account or depot instead, use `DELETE /api/accounts/:id` or `DELETE /api/depots/:id`.

### Known limits

- Tracking from a listing, Sync now and the scheduled sync have each completed against a real ING account. On a new server, the first listing or sync can still stop with `actionRequired` if ING treats the server like a new device. Approve as described above and start again.
- Only ING is supported, and the step that opens the bank connection for a listing or sync is still specific to ING. It becomes bank-neutral when a second bank is added.
- At most one run per login runs at a time, whether you started it or the scheduled sync did.
- At most two runs read from the bank at the same time, across all users. A further run waits for its turn in the order of the starts and shows as the login's current run while it waits. A run that still waits when the server stops is not started.
- Run one API server per database and per `config` volume. Runs and changes of a login, and changes of `config.yaml`, are kept apart only inside that process; a second server would overwrite the settings changes of the first.
- If another user tracks the same IBAN, that user gets a separate account with its own history. To keep one account with one history for both of you, make that user a co-owner before they track it, as described in [Sharing](api.md#sharing).

## How sync works

`syncAccount` saves the bookings in the window, the booked balance, the statement's closing balance on the window end, the new checkpoint and the account's pending entries in one database transaction. If the database refuses those writes, it returns `deliveryFailed`, and neither the bookings, the checkpoint nor the saved pending entries change. If the connection is lost or the final COMMIT fails, the outcome is unknown: the run ends with `failed` and `stateWriteFailed`, and the next run returns `recoveryRequired` with `interruptedRun`. Follow the steps in [Interrupted runs](#interrupted-runs). Bookings are stored as an insert-or-update by `id`.

Sync matches bookings by booking date, value date, amount and currency. It updates changed descriptions or bank references under the matched ID. The reader keeps the counterparty name of booked entries when the statement names one (MT940 `?32` and `?33`, camt `Cdtr` or `Dbtr` name); whether ING fills it has not been checked. Bookings with the same key get distinct IDs. Sync matches unchanged text first, then assigns the remaining IDs in read order. If two same-key bookings both change text, their IDs can swap. If a different booking replaces one with the same key, sync can treat that as a text edit. IDs also depend on the account key: use a stable key that no other account in the same database uses.

If the reader throws, sync saves nothing, leaves the checkpoint unchanged and returns `failed` with `readerThrew`. If the process stops during a read, the database keeps a record of the unfinished run, and the next sync returns `recoveryRequired`. Follow the steps in [Interrupted runs](#interrupted-runs).

After `deliveryFailed`, retry the same window. Once a checkpoint exists, a window that starts after it returns `incomplete` with `windowSkipsCheckpoint`. Before the first successful sync, nothing enforces this. Retrying with the same bookings in the same order assigns the same IDs. Retry before the window start lies more than 88 days before today, the earliest day a sync asks for.

The reader accepts closed booking dates within the period the bank advertises, counting today as its first day: for 90 days, the earliest day it accepts is 89 days before today. Sync asks for one day less, from at most 88 days before today, because a first sync that started 89 days back failed with `unexpectedBankAnswer` late in the evening while the same start passed during the day. ING does not document when its lookback moves to the next day. The reader accepts MT940 and CAMT.052.001.08 statements that identify the requested account, reconcile their booked balances and cover the requested end date. In MT940 and MT942, each entry line must keep the SWIFT field lengths: at most 16 characters for the customer reference and for the bank reference, and at most 34 for the one supplementary line. A longer line is refused instead of read as an entry, because a bank can wrap the payer's remittance text so that it starts a line of its own. If the banking library cannot parse an account's statement or its list of pending entries, that account ends with `statementUnreadable`, nothing is saved for it and its checkpoint stays; the run still reads the login's other accounts and depots. A period without bookings, which ING answers with code 3010 and a statement without bookings, counts as complete; code 3010 without such a statement still fails the read. It also checks the list of pending entries that can come with a statement (MT942, or camt.052 entries with status `PDNG`), and a damaged pending list fails that account's read. A later balance does not prove that missing statement days were empty. If approval is required, the reader stops without submitting or polling for a TAN. A `9xxx` reply during login that answers the reader's own login message halts authentication. An unreadable login reply also halts authentication. A refusal that the reader cannot match to its message ends as `replyUncorrelated` and does not halt. The reader also refuses an answer with more than 1000 segments, more than 200 account entries or more than 16 TAN method segments before it works on it: as `loginReplyUnreadable` during login, which halts authentication, and as `replyMalformed` otherwise. Sync won't try again until the halt is lifted, as described in [Authentication halt](#authentication-halt). [ING's FinTS help](https://www.ing.de/hilfe/log-in/fints/) distinguishes the Girokonto's 90-day transaction lookback from the separate requirement to log in to online banking every 90 days. A successful read alone does not prove unattended sync: compare an initial read locally, then repeat from a fresh process after a new booking appears.

## Importing bank exports

`POST /api/accounts/:id/import` adds history to an account from the CSV export that ING online banking offers for it. The [API guide](api.md#with-a-session) shows the request and its answer. Only the holder of the bank login that syncs the account can import into it. Co-owners who do not hold that login, viewers and other users get `notFound`, and so do depots, manual accounts and accounts that no bank login syncs. The app reads only ING account exports, so an account at another bank answers `importFormatUnsupported`. An import never contacts ING.

What the file becomes depends on the account:

- An account without a checkpoint takes the file as its first read. This is the case for setting up an account: track it, then import before its first sync, which tracking does not start. The server stores every row up to the file's last stored day, a checkpoint on that day, and the balance at the end of that day, both as the account's closing balance and as its booked balance dated midnight (Europe/Berlin) at the start of the next day. The next sync continues from the checkpoint and reads that day again, as every sync does. The file must reach at least the first day a sync asks for today, 88 days before today; otherwise the import answers `importGap`. A sync continues from a checkpoint only while it lies at most 88 days before today, so start the first sync soon after the import.
- An account with a checkpoint, from a sync or an earlier import, takes only older history. Its first covered day is `coveredFrom` in `GET /api/overview`, the first day of the range its stored reads cover without a gap. The server keeps only the file's rows dated before that day. The file must reach at least the day before it (`importGap` otherwise), and the file's balance at the end of that day must equal the balance the stored bookings give for it (`importBalanceMismatch` otherwise). The server then stores those rows and a closing balance on that day, and the checkpoint stays where it was. Afterwards `coveredFrom` is the file's first day, and the account's day balances reach back that far.

If the file has no day to add, for example because it is the same file a second time, the import stores nothing and answers with `added` 0.

The server checks the whole file before it stores anything, and a file that fails a check adds nothing. The file must be an ING account export in the form ING writes it: Windows-1252 text with the metadata lines, the column header and the rows newest first, with dates and amounts in ING's form. Every row must be dated inside the file's period, every row's balance must equal the next older row's balance plus the row's amount, and the balance in the metadata must equal the newest row's balance. A file that breaks any of this answers `importUnreadable`. The IBAN in the file must be the account's (`importAccountMismatch`), every currency in it must be the account's (`importCurrencyMismatch`), and the decoded file can be at most 2 MiB (`importTooLarge`).

Like a sync, an import stores closed days only. Rows dated today or later in Europe/Berlin are left out and counted in `skipped`, so the last day an import stores is yesterday at the latest.

Each stored row becomes an ordinary booked booking. Its booking date, value date, amount and currency come from the row. Its description is the purpose (`Verwendungszweck`), or the booking text (`Buchungstext`) when the purpose is empty, as the FinTS reader does it, and its counterparty is the payer or payee (`Auftraggeber/Empfänger`). The server does not store the reference in `Referenz`: whether it equals the bank reference that FinTS reports has not been checked, and a reference that a later sync sees on a different booking stops that sync with `referenceReused`. Rows with the same booking date, value date, amount and currency stay separate bookings. Imported bookings show wherever synced ones do. An import never changes the account's pending entries.

`GET /api/accounts/:id/runs` lists each stored import as a run with `kind` `import`. An import does not count as a sync: the account's `lastRun`, its `lastResult` and `lastReason` in the bank login, and `lastCompleteSync` in the overview look at syncs only. An account whose only read is an import therefore shows no sync until its first sync. An import that stores nothing records no run.

An import answers `runInProgress` while a run of the login is in progress and `syncRunning` while another change uses the login. While the login shows `interrupted: true`, it answers `importFailed`; run recover first, as described in [Interrupted runs](#interrupted-runs). Any other failure to store the file also answers `importFailed`, and so does an account that has a checkpoint but no stored closing balance. Nothing is stored in either case.

The import has these known limits:

- Before the first sync, nothing can check a first read from a file against FinTS. The first sync reads the import's last day again and matches its bookings by booking date, value date, amount and currency. If FinTS does not return every booking the file had on that day with the same four values, every later sync ends the account's read with `committedBookingMissing`. This lasts until the account's last owner removes it with `DELETE /api/accounts/:id`, which deletes its history, and tracks it again. Whether ING's CSV export and FinTS agree has not been checked against a real account yet.
- Until the first sync, the bookings on the import's last day keep the texts from the file. The first sync replaces them with the texts FinTS reports.
- The format follows one ING Girokonto export. If ING changes its columns, imports answer `importUnreadable` until the app follows the change.

## Sync diagnostics

Every non-complete reader result and every sync failure carries a fixed `reason` code. `busy` has no reason, and `authHalted` has one only if the current run caused the halt. Log `kind` and `reason` rather than entire results, which may contain banking data.

| Area | Reasons |
| --- | --- |
| Inputs and checkpoint | `invalidProfile`, `invalidWindow`, `invalidSession`, `windowSkipsCheckpoint`, `accountKeyMismatch` |
| Transport and FinTS dialogue | `transportFailed`, `replyMalformed`, `replyUncorrelated`, `unexpectedBankAnswer`, `tooManyExchanges` |
| Authentication | `approvalRequired`, `loginRejected`, `initializationRefused`, `loginReplyUnreadable` |
| Account and orders | `accountNotFound`, `accountNotSupported`, `ordersUnavailable`, `lookbackExceeded` |
| Statements and bookings | `statementAccountMismatch`, `statementSequenceBroken`, `statementUnbalanced`, `statementEndNotCovered`, `statementUnreadable`, `bookingInvalid`, `bookingOutsideWindow` |
| Pending entries with an invalid date, amount, currency or reference, or a missing part | `pendingInvalid` |
| Pending entries, incomplete (for example summary counts or totals do not match) | `pendingIncomplete` |
| Securities depot answer invalid (format, date, number or currency) | `depotInvalid` |
| Securities depot answer incomplete (pages or total do not add up) | `depotIncomplete` |
| Booked balance | `balanceInvalid`, `balanceBeforeWindowEnd` |
| Sync and delivery | `readResultInvalid`, `readerThrew`, `committedBookingMissing`, `referenceReused`, `deliveryFailed`, `unexpectedError` |
| State and recovery | `stateUnreadable`, `stateWriteFailed`, `sessionUnreadable`, `sessionFormatUnknown`, `interruptedRun`, `recoveryAcknowledgementRequired` |

To see where a read stopped, switch on the [debug trace](#debug-trace).

## Debug trace

When a listing or sync fails and its reason does not explain why, the API server can print a trace of the run's exchanges with ING to its log. Start the server with `--debug` to switch the trace on. Under Compose, add a `command` to the `app` service in `compose.override.yaml`, next to any settings you already keep there, and recreate the container:

```yaml
services:
  app:
    command: ["--debug"]
```

```sh
docker compose up -d app
```

The server then prints `Debug trace on: every bank run prints a FinTS trace to this log.` before `Listening on port 8080.`, and `docker compose logs app` shows the traces. To switch the trace off, remove the `command` line again, or delete `compose.override.yaml` if it holds nothing else, and run `docker compose up -d app` once more. The server accepts no other argument: anything else stops it at once with `Usage: serve.ts [--debug]` and exit status 2. In the development shell, add `--debug` after `scripts/serve.ts`.

The flag starts no run by itself. While it is on, every listing and sync prints a trace, whether you started it or the scheduled sync did, so switch it on for the run you want to look at and off again afterwards. Each run is a real sign-in at ING. Before you start one to trace an unexplained failure, check in ING online banking that your access is not locked and that your username and PIN are correct; a refusal that the app cannot match to its login message ends with `replyUncorrelated` without halting the login, so the next run signs in again.

After each run has ended and its result is recorded, the server prints one block for it in one piece, so the blocks of runs that end at the same time do not mix. Every line of the block starts with `debug: `. These are the first lines of a sync against the app's simulated bank, so every value in them is invented:

```text
debug: sync run of bank login 3cdb6f31-bc2a-462a-9b82-b782c679067b ended complete
debug: #1 sent HNHBK:1 HNVSK:998 HNVSD:999 HNSHK:2 HKIDN:3 HKVVB:4 HKSYN:5 HNSHA:6 HNHBS:7 | reply HNHBK:1 HIRMG:2 [0020,3920] HISYN:3 HIBPA:4 HIPINS:5 HISALS:6 HIKAZS:7 HIUPA:8 HIUPD:9 HIUPD:10 HIUPD:11 HIKIM:12 HIWPDS:13 HNHBS:14 | header messageNumber=ok dialog=ok reference=ok
debug: #2 sent HNHBK:1 HNVSK:998 HNVSD:999 HNSHK:2 HKEND:3 HNSHA:4 HNHBS:5 | reply HNHBK:1 HIRMG:2 [0100] HNHBS:3 | header messageNumber=ok dialog=ok reference=ok
debug: account type=CheckingAccount typeRule=ok iban=ok currency=EUR bank=ok national=ok orders=ok
debug: #3 sent HNHBK:1 HNVSK:998 HNVSD:999 HNSHK:2 HKIDN:3 HKVVB:4 HNSHA:5 HNHBS:6 | reply HNHBK:1 HIRMG:2 [0020,3920] HNHBS:3 | header messageNumber=ok dialog=ok reference=ok
debug: #4 sent HNHBK:1 HNVSK:998 HNVSD:999 HNSHK:2 HKKAZ:3 HNSHA:4 HNHBS:5 | reply HNHBK:1 HIRMG:2 [0010] HIRMS:3→3 [3040] HIKAZ:4→3 HNHBS:5 | header messageNumber=ok dialog=ok reference=ok
```

The first line names the kind of run (`sync` or `listing`), the ID of the bank login, the run's result as in `lastRun.result` and, in parentheses, its reason when it has one. A run that ended before it opened a connection to ING, for example with `credentialsMissing`, `credentialsUnreadable` or `bankAccessUnconfigured`, prints only this line. A run that opened the connection but exchanged nothing with ING, for example because the login was already halted, prints `debug: No messages were exchanged with ING.` after it.

Each `#` line is one exchange with ING; the number counts the exchanges of the whole run, across all its accounts and depots. `sent` lists the segments of the message the app sent, and `reply` the segments of ING's answer, each as its segment ID and number. A reply segment that refers to a sent segment shows that segment's number after `→`, and ING's numeric answer codes follow in brackets. `header` says whether the message number and the dialog ID of the reply matched (`ok` or `mismatch`), and whether its reference to the sent message matched: `ok`, `absent`, or `mismatch` with the parts that differed in parentheses. An answer the app could not use shows `(unreadable body)`, `(no usable FinTS reply)` or `(undecodable)` instead of segments, and `header unavailable`.

The other lines appear only when they apply:

- `account` describes a tracked account when the app checks it in ING's list: `type` is the account category that ING states (for example `CheckingAccount`) or `absent`; `typeRule` is `ok` or `unsupported` for whether the app reads that type of account (a savings account, or an account whose type ING does not state, needs the balance and statement orders listed); `iban`, `currency`, `bank` and `national` say whether the IBAN, the currency, the bank code and the account number matched; and `orders` says whether ING lists the balance and statement orders for the account (`ok` or `missing`). An `account` line equal to the previous `account` line is left out.
- `failed check:` names a check of ING's answer that failed: a reply-correlation check, such as `messageNumber` or `dialogId`, or a check of the summary of pending entries, such as `pendingDebitSum`. When an account ends with `pendingInvalid` or `pendingIncomplete`, ING's list of pending entries for that account was damaged or incomplete; the trace then shows the exchanges, a `failed check:` line when a pending-summary check failed, and no `failed stage:` line.
- `failed stage:` appears only when an account, a depot or the whole run ended with `unexpectedError` or `statementUnreadable`, after the exchanges of that read. It names the last step the read had started (`synchronization`, `discovery`, `statement`, `balance` or `depot`) and a fixed label for where the error came from: `library` for the banking library, `reader` for this app, `mt940Frame`, `mt940Entry`, `mt940Statement`, `mt940Date`, `mt940Token` or `mt940Other` for ING's MT940 statement, `mt942Frame`, `mt942Statement`, `mt942Field` or `mt942Other` for its MT942 list of pending entries, and `camt` or `camtPending` for its camt format.
- `mt940` and `mt942` follow a `failed stage:` line with `mt940Frame` or `mt942Frame`, when the layout of ING's statement or of its MT942 list of pending entries was not accepted. The line has the form `mt940 statement=<n> line=<n> of=<n> expected=<rule> kind=<line kind> previous=<line kind> endings=<endings>`: the statement and the line number where the layout check stopped, the total line count, the rule that failed (`reference`, `account`, `sequence`, `opening`, `closing`, `floor`, `terminator` or `end`), the kind of that line and of the line before it (a field tag such as `:86:`, or `blank`, `dash`, `dashText`, `colonText`, `text` or `none`) and the kind of line endings (`crlf`, `lf`, `cr`, `mixed` or `none`).
- `mt535` appears only when the layout check of ING's securities statement (MT535) stopped, which ends that depot with `depotInvalid` or `depotIncomplete`. It follows that depot's exchanges, so with several depots it can stand in the middle of the trace, once for each depot whose layout check stopped. It has the form `mt535 line=<n> of=<n> expected=<rule> kind=<line kind> previous=<line kind> endings=<endings>`, with the same fields as an `mt940` line except the statement number; its rule is `genl`, `sequence`, `page`, `safekeeping`, `date`, `holding`, `quantity`, `price`, `value`, `total`, `text` or `end`. A depot that ends with one of these reasons for another cause, such as a total that does not add up, gets no `mt535` line, and the trace cannot show more about that cause.

In the `mt940`, `mt942` and `mt535` lines, a text line that itself starts like a field tag can appear as its kind with that prefix of up to 5 characters, and a value the app cannot confirm shows as `unknown`.

The trace holds only the bank login's ID, segment IDs and numbers, ING's numeric answer codes, fixed labels, check names, line numbers and counts, and those tag-like prefixes. It never shows your username, PIN, IBAN, account number, depot number, amounts, booking text, the amounts or text of pending entries, securities, ISINs, quantities, prices, ING's answer texts or error messages, or a raw FinTS message. Without `--debug`, the server collects no trace and prints none of these lines.
