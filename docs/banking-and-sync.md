# Banking and sync

This guide covers bank logins, syncs, the import of bank export files and what to do when ING refuses a sign-in. It is for everyone who uses a bank login, in the web app or through the API. The [API guide](api.md#bank-logins) lists the routes with their fields.

- **Steps:** [add a bank login](#add-a-bank-login), [sync now](#sync-now), [sync every day](#sync-every-day), [sign in at ING every 90 days](#online-banking-sign-in-every-90-days), [approval](#approval), [authentication halt](#authentication-halt), [interrupted runs](#interrupted-runs), [import a bank export](#import-a-bank-export), [stop tracking](#stop-tracking-an-account-or-depot), [delete a bank login](#delete-a-bank-login), [debug trace](#debug-trace).
- **Reference:** [state of a bank login](#state-of-a-bank-login), [run results](#run-results), [reason codes](#reason-codes), [scheduled sync](#scheduled-sync), [import rules](#import-rules), [lines of a debug trace](#lines-of-a-debug-trace), [known limits](#known-limits).
- **Background:** [how sync works](#how-sync-works).

## Steps

### Add a bank login

A bank login holds your ING username and PIN so that the server can read your accounts when you start a sync, and once a day if you switch automatic sync on.

- Only you can see, use or change your bank logins. An admin cannot open them, but deleting your user deletes them, and disabling your user stops their automatic sync.
- An admin must have set the [FinTS product ID](configuration.md) first.

In the web app:

1. Open Settings → Banks and sync and press Add bank.
2. Enter a name for the bank, your ING login name and your PIN. Choose whether the app syncs this login every day, and at what time.
3. Press Connect bank. The app saves the login, opens Choose accounts and asks ING for your accounts.
4. For each account or depot you want, enter a name if you like, choose the kind of an account when the app asks for it, and then tick its box. Ticking tracks it at once.
5. If you want more history than a first sync reads, [import a bank export](#import-a-bank-export) now, before the first sync.
6. Close Choose accounts with Done, which starts no sync, and press Sync now on the login.

Through the API:

1. Add the login with `POST /api/bank-logins`. Saving checks only the form of the username and PIN and never contacts ING.
2. Start a listing with `POST /api/bank-logins/:id/listing`. It answers `202` at once and runs in the background.
3. Poll `GET /api/bank-logins/:id` every few seconds until `run` is `null`, then read `lastRun`.
4. Read the entries with `GET /api/bank-logins/:id/listing`. Track the ones you want with `POST /api/bank-logins/:id/accounts` and `POST /api/bank-logins/:id/depots`. Tracking takes only entries of the last listing that the app can read. If an entry shows no `bankKind`, also send `kind` with `checking`, `savings` or `creditCard`.
5. Start the first sync with `POST /api/bank-logins/:id/sync` and poll it the same way.

How the app keeps the username and PIN:

- The server encrypts both with `SESSION_KEY`, bound to this login. No answer, log line or error ever contains them.
- You cannot store the same ING username in two of your bank logins (`loginDuplicate`), because two logins with one access would log in twice with a wrong PIN.

### Sync now

- **In the web app** press Sync now on the bank login, under Settings → Banks and sync or on the dashboard.
- **Through the API** send `POST /api/bank-logins/:id/sync`, then poll `GET /api/bank-logins/:id` until `run` is `null` and read `lastRun`.

A sync does this:

1. It reads the tracked accounts of the login one after the other, each from its own checkpoint day to yesterday. An account without a checkpoint is read from 88 days before today.
2. If the accounts ended `complete` or `partial`, it reads the tracked depots.
3. If it ends `complete` or `partial`, it tags the bookings that belong to your savings goals: [Automatic goal tags](api.md#automatic-goal-tags).
4. After the same results it sorts the new bookings into your categories: [Automatic categories](api.md#automatic-categories). It waits at most 15 seconds for the tags and the sorting together. Longer runs go on in the background.
5. After the same results it starts a new forecast of your cash with the model, for every owner of the accounts: [Cash forecast](api.md#cash-forecast). It does not wait for that.

The run shows as finished only after these steps. Neither the tags, the categories nor the forecast change its result.

A failure that concerns the whole login stops the run, and what comes after it is not read. [Run results](#run-results) explains how a run can end. A second start while a run of the same login is in progress answers `runInProgress`.

### Sync every day

Each bank login has its own automatic sync, which is off by default. Only the holder of the login can switch it on or change its time.

1. Open Settings → Banks and sync and choose Automatic sync… in the login's menu.
2. Switch on Sync automatically every day and set the sync time in German time (Europe/Berlin). The default is `06:00`.
3. Press Save.

Through the API, change `sync` with `PATCH /api/bank-logins/:id`, for example `{ "sync": { "enabled": true } }`. You can also send `sync` with both `enabled` and `time` when you add the login.

To stop it, switch it off the same way, or send `{ "sync": { "enabled": false } }`. Its runs then start only on request. [Scheduled sync](#scheduled-sync) lists when a daily sync does not run.

### Online banking sign-in every 90 days

ING requires you to sign in to ING online banking at least every 90 days. Otherwise ING refuses the FinTS sign-in, and the app treats that refusal like a wrong PIN and [halts the login](#authentication-halt). The app warns you from 7 days before the date.

1. Sign in to ING online banking at ing.de or in the ING app once.
2. Press Done. In the web app, the button Sign in to ING appears on the login 7 days before the date and opens a dialog with Done. Through the API, send `POST /api/bank-logins/:id/web-sign-in`, which needs no body and works at any time.

What Done does and does not do:

- It records the current time, restarts the 90 days and lifts an authentication halt.
- It leaves the stored username and PIN as they are, so you never need to enter them again for this.
- The app cannot see when you sign in at ING. It counts the 90 days from the last time you saved the username and PIN or pressed Done.
- ING normally asks for no TAN when the app reads. If it does, follow [Approval](#approval).

### Approval

If ING asks for approval, the run stops with `actionRequired`, nothing is submitted, and the login shows the time in `approvalNeededSince`. The app cannot approve.

1. Log in to ING online banking or the ING app once and confirm what it asks for.
2. Start the run again:
   - **If the login tracks an account or depot,** start Sync now. In the web app, press Sign in to ING on the login and then Sync now in its dialog.
   - **If it tracks none yet,** start a new listing with Choose accounts in the login's menu, or with `POST /api/bank-logins/:id/listing`. A sync that has nothing to read ends with `complete` without contacting ING.

The next listing or sync that ends with `complete` or `partial` clears `approvalNeededSince`. Done does not clear it.

### Authentication halt

If ING refuses the login, the run ends with `authHalted`, and the server never tries this login again by itself, because ING locks your online access after repeated wrong PINs. The usual causes are a wrong PIN and the [90-day rule](#online-banking-sign-in-every-90-days). The app cannot tell them apart, because ING may refuse both alike.

> **Check at ing.de before you press Done.** Done after a wrong PIN costs one more failed sign-in at ING.

1. Sign in to ING online banking at ing.de with the same username and PIN.
2. Lift the halt:
   - **If that works,** press Sign in to ING on the login and then Done in its dialog. Through the API, send `POST /api/bank-logins/:id/web-sign-in`.
   - **If ING says the PIN is wrong,** save the correct username and PIN with Change login, in the same dialog or in the login's menu, or with `PUT /api/bank-logins/:id/credentials`. A save lifts the halt even with unchanged values, and it also restarts the 90 days.
3. Start Sync now. If the login tracks no account or depot yet, start a new listing instead, with Choose accounts or `POST /api/bank-logins/:id/listing`.

One kind of refusal does not halt the login: an answer that the app cannot match to the login message it sent ends the run with `replyUncorrelated`, and the scheduled sync signs in again on the next day. If a login shows that reason, check at ing.de that your access is not locked before the next daily sync.

### Interrupted runs

If the server stops while a run reads from ING, the login shows `interrupted: true`, and no further run reaches ING: it ends with `recoveryRequired`. This happens, for example, when the container was killed or the 30-second wait at stop ran out. A run that is still in progress on this server never shows as interrupted. If the server stops between two reads, the login is not interrupted, and `lastRun.result` stays `null`.

1. Press Recover on the login, which then opens the dialog Sign in to ING, or send `POST /api/bank-logins/:id/recover`. It answers `{ "result": "recovered" }` once it has closed the unfinished run, or `{ "result": "notNeeded" }` if there was nothing to close. The web app shows another button first in these states:
   - **Sign in to ING, because the 90-day sign-in is due:** sign in at ing.de, press Done in the dialog and close it. Recover then appears.
   - **Add login:** save the username and PIN first.
   - **Sign in to ING, because ING asked for approval:** Recover does not appear while `approvalNeededSince` is set. Use the API route.
2. After `recovered`, the login is halted. Sign in to ING online banking at ing.de, then press Done in that dialog or save the username and PIN again, as under [Authentication halt](#authentication-halt).
3. Start Sync now. If the login tracks no account or depot yet, start a new listing instead, with Choose accounts or `POST /api/bank-logins/:id/listing`. The checkpoints from before the run still apply.

If that does not help:

- `recoveryFailed` means that the run could not be closed. It stays interrupted.
- `stateUnreadable` means that the saved bookings or checkpoint could not be read; nothing was changed. If runs keep ending with `failed` and `stateUnreadable`, [restore the database](deployment.md#restore) from a backup whose checkpoints are at most 88 days before today.
- Do not delete rows from the database to force a retry.

### Import a bank export

An import adds history to a tracked account from the CSV export that ING online banking offers for it. It never contacts ING. Only the holder of the bank login that syncs the account can import into it.

1. In ING online banking, export the account's bookings as CSV, for a period that ends today and reaches back as far as you want.
2. Choose Import history. The web app offers it in two places:
   - in Choose accounts, under a tracked account that has no history yet;
   - in the login's menu under Settings → Banks and sync, once the login tracks an account.
3. Choose the account and the file, then press Import. Through the API, send the file with `POST /api/accounts/:id/import`.
4. If the account had never synced, start its first sync soon. A sync continues from the imported checkpoint only while that lies at most 88 days before today.

[Import rules](#import-rules) says what the server stores and when it refuses a file.

### Stop tracking an account or depot

> **This deletes the depot with its snapshots, or the account with its whole history.** Only an account that another user co-owns stays, with that user. It cannot be undone.

1. Open Settings → Banks and sync and choose Choose accounts in the login's menu. The app asks ING for a new list first.
2. Untick the account or depot and confirm with Stop tracking.

Through the API, use [`DELETE /api/accounts/:id`](api.md#delete-apiaccountsid) or [`DELETE /api/depots/:id`](api.md#delete-apidepotsid). This is the only way when ING no longer lists the item or the listing fails.

### Delete a bank login

> **This cannot be undone.** Make a [backup](deployment.md#backups) first if you might need the history.

Choose Remove bank in the login's menu and confirm, or send `DELETE /api/bank-logins/:id`. It deletes:

- the login, its username and PIN and its last listing;
- every depot tracked under it, with its snapshots;
- every account tracked under it that no other user co-owns, with its bookings, balances and runs.

An account that another user co-owns stays with that user, with its history but without a bank login, as described in [Joint accounts](api.md#joint-accounts-and-their-bank-login).

### Debug trace

When a listing or sync fails and its reason does not explain why, the API server can print a trace of the run's exchanges with ING to its log.

1. Check in ING online banking that your access is not locked and that your username and PIN are correct. Each run is a real sign-in at ING. A refusal that ends with `replyUncorrelated` does not halt the login, so the next run signs in again.
2. Under Compose, add a `command` to the `app` service in `compose.override.yaml`, next to any settings you already keep there:

   ```yaml
   services:
     app:
       command: ["--debug"]
   ```

   In the development shell, add `--debug` after `scripts/serve.ts` instead.
3. Recreate the container:

   ```sh
   docker compose up -d app
   ```

   The server prints `Debug trace on: every bank run prints a FinTS trace to this log.` before `Listening on port 8080.`
4. Start the run you want to look at. The flag starts no run by itself.
5. Read the trace with `docker compose logs app`. [Lines of a debug trace](#lines-of-a-debug-trace) explains it.
6. Switch the trace off again: remove the `command` line, or delete `compose.override.yaml` if it holds nothing else, and run `docker compose up -d app` once more.

While the flag is on, every listing and sync prints a trace, whether you started it or the scheduled sync did. Without `--debug`, the server collects no trace. It accepts no other argument: anything else stops it at once with `Usage: serve.ts [--debug]` and exit status 2.

## Reference

### State of a bank login

`GET /api/bank-logins/:id` shows these fields, and the web app shows the same state as a badge and a next step:

| Field | Values |
| --- | --- |
| `credentials` | `stored`, `missing` or `unreadable`, for the username and PIN. |
| `sync` | `{ "enabled", "time" }`: whether the login syncs by itself, off by default, and the daily time `HH:MM` in Europe/Berlin time, by default `06:00`. |
| `run` | The run in progress, or `null`. |
| `lastRun` | The last run with its `result` and `reason`. |
| `authHalted` | `true` after ING refused the login or after you recovered an interrupted run, until you press Done or save the username and PIN. |
| `approvalNeededSince` | When ING asked for approval, or `null`. |
| `interrupted` | `true` when a run was cut off and needs [Recover](#interrupted-runs). |
| `webSignIn` | The online banking sign-in: `confirmedAt` is the last time you saved the username and PIN or pressed Done, `dueAt` is 90 days later, and `status` is one of the values below. |

| `webSignIn.status` | Meaning |
| --- | --- |
| `unknown` | No time is recorded. |
| `ok` | The date is more than 7 days away. |
| `dueSoon` | From 7 days before `dueAt`. Treat it as the warning. |
| `overdue` | From `dueAt` on. |

Done, Recover, a save of the username and PIN, tracking, an import and a deletion answer `runInProgress` while a run or another change of the login is in progress. They answer `syncRunning` if something else holds the lock of the login or the account in the database.

### Run results

`lastRun.result` is one of these. A listing ends with the same results, except `partial`.

| Result | Meaning |
| --- | --- |
| `complete` | Every tracked account and depot was read and saved. |
| `partial` | At least one account or depot failed for a reason that concerns only it. Every other one was read and saved. `lastResult` and `lastReason` of each account and depot show which failed; `GET /api/accounts/:id/runs` shows the history of an account. |
| `actionRequired` | ING asked for approval. Nothing was submitted, and the login shows `approvalNeededSince`. |
| `authHalted` | ING refused the login in this run, or the login was already halted, in which case nothing was sent. Either way the login shows `authHalted: true`. |
| `recoveryRequired` | An earlier run of the login was interrupted, so nothing was sent. The login shows `interrupted: true`. |
| `busy` | Another change held the lock of the login or of one of its accounts. Try again in a moment. |
| `failed` | The run stopped for a reason that concerns the whole login, such as a lost connection to ING; `reason` names it. |
| `credentialsMissing` | No username and PIN are stored for the login. Nothing was sent. |
| `credentialsUnreadable` | The stored username and PIN cannot be decrypted, for example after a change of the session passphrase. Nothing was sent; save them again. |
| `bankAccessUnconfigured` | No FinTS product ID is set in `config.yaml`. Nothing was sent. |

`lastResult` of a single account or depot has values of its own:

| Item | `lastResult` | Meaning |
| --- | --- | --- |
| Account | `complete` | It was read and saved. |
| Account | `noChange` | Nothing was saved; `lastReason` says why. |
| Account | `stateUpdated` | Only the state of the login was saved, such as an authentication halt; `lastReason` says why. |
| Account | `rejected` | The database refused the save. |
| Account | `interrupted` | The run was cut off. |
| Depot | `saved` | It was read and saved. |
| Depot | `incomplete`, `failed`, `actionRequired`, `deliveryFailed` | Nothing was saved; `lastReason` says why. |
| Depot | `notRead` | An earlier depot of the same run stopped it. |

An account or depot that a run did not reach for another reason keeps the `lastResult` of an earlier run. Read it together with `lastRun.result`.

### Reason codes

`lastRun.reason` is one of these fixed codes, or `null`. Every failed or incomplete read carries one. These have none: `busy`, `credentialsMissing`, `credentialsUnreadable`, `bankAccessUnconfigured`, a depot's `notRead`, and `authHalted` unless the current run caused the halt.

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

- If you use the reader in your own code, log `kind` and `reason` rather than entire results, which may contain banking data.
- To see where a read stopped, switch on the [debug trace](#debug-trace).
- [The session passphrase](deployment.md#if-only-the-fints-session-cannot-be-used) says what to do about `sessionUnreadable` and `sessionFormatUnknown`.

### Scheduled sync

The server syncs each bank login once a day at that login's own time while its [automatic sync](#sync-every-day) is on. Each run is exactly like Sync now, and its result appears in the login's `lastRun`.

These logins are left out, so a halted login stays untouched until you press Done or save the username and PIN:

- a login whose automatic sync is off;
- a login held by a disabled user;
- a login without a stored username and PIN, or without a tracked account or depot;
- a login with `authHalted: true` or `approvalNeededSince`;
- a login whose run is still in progress;
- a login whose `webSignIn.status` is `overdue`, because ING would probably refuse that sign-in and halt the login. Sync now still runs it when you start it.

A login that shows `interrupted: true`, or whose username and PIN are `unreadable`, never reaches ING either: it is left out, or its run ends at once with `recoveryRequired` or `credentialsUnreadable`.

Special times:

- **Clocks go forward:** a time inside the skipped hour runs at 03:00.
- **Clocks go back:** a repeated time runs once. A login runs at most once for each of its daily times.
- **The server was stopped:** a missed time does not run when the server starts again. The login runs at its next time, and because each account is read from its checkpoint, that run also reads the missed days.

The server prints these lines, which `docker compose logs app` shows:

| Line | When |
| --- | --- |
| `Scheduled sync: 1 started, 0 skipped.` | The queue ran empty, or the server stopped or could not check the next login before that. The line holds counts only and is left out when no login had its turn. `skipped` counts the logins whose web sign-in is overdue and those busy with another run or change when their turn came. A login that is being listed or reads its depots at that moment is left out without being counted. |
| `Scheduled sync failed.` | The server cannot read its bank logins from the database. It prints this once, not every minute, and after the counts if the queue was not empty. |

Minutes in which no login is due print nothing. [How the scheduled sync queues logins](#how-the-scheduled-sync-queues-logins) explains the order.

### Import rules

What the file becomes depends on the account:

| | Account without a checkpoint | Account with a checkpoint, from a sync or an earlier import |
| --- | --- | --- |
| Purpose | The file is the account's first read. Import it after you track the account and before its first sync, which tracking does not start. | The file adds older history. |
| The file must end on or after | the first day a sync asks for today, 88 days before today (`importGap` otherwise) | the day before the account's first covered day (`importGap` otherwise) |
| The file must match | | the balance that the stored bookings give for the end of that day (`importBalanceMismatch` otherwise) |
| The server stores | every row up to the file's last stored day | only the rows dated before the first covered day |
| Balance | the balance at the end of the last stored day, as the closing balance and as the booked balance dated midnight (Europe/Berlin) at the start of the next day | a closing balance on the day before the first covered day |
| Checkpoint | on the last stored day. The next sync continues from there and reads that day again, as every sync does. | unchanged |

The first covered day is `coveredFrom` in `GET /api/overview`: the first day of the range that the account's stored reads cover without a gap. After an import of older history it is the file's first day, and the account's day balances reach back that far.

The server checks the whole file before it stores anything, and a file that fails a check adds nothing:

| Refusal | Condition |
| --- | --- |
| `importFormatUnsupported` | The app reads only ING account exports, so an account at another bank gets this. |
| `importTooLarge` | The decoded file is larger than 2 MiB. A request body over 3 MiB answers `invalidRequest` instead. |
| `importUnreadable` | The file is not an ING account export in the form ING writes it: Windows-1252 text with the metadata lines, the column header and the rows newest first, with dates and amounts in ING's form. |
| `importUnreadable` | A row is dated outside the file's period, a row's balance does not equal the next older row's balance plus the row's amount, or the balance in the metadata does not equal the newest row's balance. |
| `importAccountMismatch` | The IBAN in the file is not the account's. |
| `importCurrencyMismatch` | A currency in the file is not the account's. |
| `notFound` | You do not hold the login that syncs the account. Co-owners who do not hold it, viewers and other users get this, and so do depots, manual accounts and accounts that no bank login syncs. |
| `importFailed` | The login shows `interrupted: true`, so [recover](#interrupted-runs) first. Also any other failure to store the file, and an account that has a checkpoint but no stored closing balance. Only when the database connection is lost at the very end can the file have been stored anyway. Import it again; a stored file then adds nothing. |

What the server stores for each row:

- **Closed days only,** as a sync does. Rows dated today or later in Europe/Berlin are left out and counted in `skipped`, so the last stored day is yesterday at the latest.
- **Dates and amount:** the booking date, value date, amount and currency of the row. Rows with the same four values stay separate bookings.
- **Description:** the purpose (`Verwendungszweck`), or the booking text (`Buchungstext`) when the purpose is empty, as the FinTS reader does it.
- **Counterparty:** the payer or payee (`Auftraggeber/Empfänger`).
- **Not the reference** in `Referenz`. Whether it equals the bank reference that FinTS reports has not been checked, and a reference that a later sync finds on a new booking, while an older stored booking already has it, ends that account's read with `referenceReused`.

How imported history shows:

- Imported bookings show wherever synced ones do. An import never changes the account's pending entries.
- `GET /api/accounts/:id/runs` lists each stored import as a run with `kind` `import`. An import that stores nothing records no run.
- An import starts no run of the [cash forecast's model](api.md#when-the-model-runs). The next run reads the imported days.
- An import does not count as a sync. `lastRun`, the account's `lastResult` and `lastReason` in the bank login, and `lastCompleteSync` in the overview look at syncs only. An account whose only read is an import shows no sync until its first one.
- If the file has no day to add, for example because it is the same file a second time, the import stores nothing and answers with `added` 0.

### Lines of a debug trace

After each run has ended and its result is recorded, the server prints one block for it in one piece, so the blocks of runs that end at the same time do not mix. Every line of the block starts with `debug: `. These are the first lines of a sync against the app's simulated bank, so every value in them is invented:

```text
debug: sync run of bank login 3cdb6f31-bc2a-462a-9b82-b782c679067b ended complete
debug: #1 sent HNHBK:1 HNVSK:998 HNVSD:999 HNSHK:2 HKIDN:3 HKVVB:4 HKSYN:5 HNSHA:6 HNHBS:7 | reply HNHBK:1 HIRMG:2 [0020,3920] HISYN:3 HIBPA:4 HIPINS:5 HISALS:6 HIKAZS:7 HIUPA:8 HIUPD:9 HIUPD:10 HIUPD:11 HIKIM:12 HIWPDS:13 HNHBS:14 | header messageNumber=ok dialog=ok reference=ok
debug: #2 sent HNHBK:1 HNVSK:998 HNVSD:999 HNSHK:2 HKEND:3 HNSHA:4 HNHBS:5 | reply HNHBK:1 HIRMG:2 [0100] HNHBS:3 | header messageNumber=ok dialog=ok reference=ok
debug: account type=CheckingAccount typeRule=ok iban=ok currency=EUR bank=ok national=ok orders=ok
debug: #3 sent HNHBK:1 HNVSK:998 HNVSD:999 HNSHK:2 HKIDN:3 HKVVB:4 HNSHA:5 HNHBS:6 | reply HNHBK:1 HIRMG:2 [0020,3920] HNHBS:3 | header messageNumber=ok dialog=ok reference=ok
debug: #4 sent HNHBK:1 HNVSK:998 HNVSD:999 HNSHK:2 HKKAZ:3 HNSHA:4 HNHBS:5 | reply HNHBK:1 HIRMG:2 [0010] HIRMS:3→3 [3040] HIKAZ:4→3 HNHBS:5 | header messageNumber=ok dialog=ok reference=ok
```

**The first line** names the kind of run (`sync` or `listing`), the ID of the bank login, the run's result as in `lastRun.result` and, in parentheses, its reason when it has one.

- A run that ended before it opened a connection to ING, for example with `credentialsMissing`, `credentialsUnreadable` or `bankAccessUnconfigured`, prints only this line.
- A run that opened the connection but exchanged nothing with ING, for example because the login was already halted, prints `debug: No messages were exchanged with ING.` after it.

**Each `#` line** is one exchange with ING. The number counts the exchanges of the whole run, across all its accounts and depots.

| Part | Meaning |
| --- | --- |
| `sent` | The segments of the message the app sent, each as its segment ID and number. |
| `reply` | The segments of ING's answer. A segment that refers to a sent segment shows that segment's number after `→`, and ING's numeric answer codes follow in brackets. An answer the app could not use shows `(unreadable body)`, `(no usable FinTS reply)` or `(undecodable)` instead. |
| `header` | Whether the message number and the dialog ID of the reply matched (`ok` or `mismatch`), and whether its reference to the sent message matched: `ok`, `absent`, or `mismatch` with the parts that differed in parentheses. It is `header unavailable` for an answer the app could not use. |

**The other lines** appear only when they apply:

| Line | When it appears |
| --- | --- |
| `account` | The app checked a tracked account in ING's list. A line equal to the previous `account` line is left out. |
| `failed check:` | A check of ING's answer failed: a reply-correlation check, such as `messageNumber` or `dialogId`, or a check of the summary of pending entries, such as `pendingDebitSum`. |
| `failed stage:` | An account, a depot or the whole run ended with `unexpectedError` or `statementUnreadable`. The line follows the exchanges of that read. |
| `mt940`, `mt942` | The layout of ING's statement or of its MT942 list of pending entries was not accepted. It follows a `failed stage:` line with `mt940Frame` or `mt942Frame`. |
| `mt535` | The layout check of ING's securities statement (MT535) stopped, which ends that depot with `depotInvalid` or `depotIncomplete`. It follows that depot's exchanges, so with several depots it can stand in the middle of the trace, once for each such depot. |

Fields of an `account` line:

| Field | Values |
| --- | --- |
| `type` | The account category that ING states, for example `CheckingAccount`, or `absent`. |
| `typeRule` | `ok` or `unsupported`: whether the app reads that type of account. A savings account, or an account whose type ING does not state, needs the balance and statement orders listed. |
| `iban`, `currency`, `bank`, `national` | Whether the IBAN, the currency, the bank code and the account number matched. |
| `orders` | `ok` or `missing`: whether ING lists the balance and statement orders for the account. |

A `failed stage:` line names two things:

- **The last step the read had started:** `synchronization`, `discovery`, `statement`, `balance` or `depot`.
- **Where the error came from:**
  - `library` for the banking library, `reader` for this app;
  - `mt940Frame`, `mt940Entry`, `mt940Statement`, `mt940Date`, `mt940Token` or `mt940Other` for ING's MT940 statement;
  - `mt942Frame`, `mt942Statement`, `mt942Field` or `mt942Other` for its MT942 list of pending entries;
  - `camt` or `camtPending` for its camt format.

`mt940` and `mt942` lines have the form `mt940 statement=<n> line=<n> of=<n> expected=<rule> kind=<line kind> previous=<line kind> endings=<endings>`. An `mt535` line has the form `mt535 line=<n> of=<n> expected=<rule> kind=<line kind> previous=<line kind> endings=<endings>`.

| Field | Meaning |
| --- | --- |
| `statement`, `line`, `of` | The statement and the line number where the layout check stopped, and the total line count. |
| `expected` | The rule that failed. For `mt940` and `mt942`: `reference`, `account`, `sequence`, `opening`, `closing`, `floor`, `terminator` or `end`. For `mt535`: `genl`, `sequence`, `page`, `safekeeping`, `date`, `holding`, `quantity`, `price`, `value`, `total`, `text` or `end`. |
| `kind`, `previous` | The kind of that line and of the line before it: a field tag such as `:86:`, or `blank`, `dash`, `dashText`, `colonText`, `text` or `none`. |
| `endings` | The kind of line endings: `crlf`, `lf`, `cr`, `mixed` or `none`. |

A text line that itself starts like a field tag can appear as its kind with that prefix of up to 5 characters. A value the app cannot confirm shows as `unknown`.

What the trace cannot show:

- When an account ends with `pendingInvalid` or `pendingIncomplete`, ING's list of pending entries for that account was damaged or incomplete. The trace then shows the exchanges, a `failed check:` line when a pending-summary check failed, and no `failed stage:` line.
- A depot that ends with `depotInvalid` or `depotIncomplete` for another cause than its layout, such as a total that does not add up, gets no `mt535` line.

What the trace holds is safe to share:

- **It holds only** the bank login's ID, segment IDs and numbers, ING's numeric answer codes, fixed labels, check names, line numbers and counts, and those tag-like prefixes.
- **It never shows** your username, PIN, IBAN, account number, depot number, amounts, booking text, the amounts or text of pending entries, securities, ISINs, quantities, prices, ING's answer texts or error messages, or a raw FinTS message.

### Known limits

Bank logins and syncs:

- Tracking from a listing, Sync now and the scheduled sync have each completed against a real ING account. On a new server, the first listing or sync can still stop with `actionRequired` if ING treats the server like a new device. Follow [Approval](#approval) and start again.
- Only ING is supported, and the step that opens the bank connection for a listing or sync is still specific to ING. It becomes bank-neutral when a second bank is added.
- An account whose checkpoint is more than 88 days old cannot be synced any more, for example after a long pause: each sync ends its read with `windowSkipsCheckpoint` and stores nothing for it. An import does not help, because it adds only older days. Only removing the account and tracking it again starts over, which deletes its history.
- A login tracks at most 10 accounts and 10 depots, and a user holds at most 20 bank logins.
- At most one run per login runs at a time, whether you started it or the scheduled sync did.
- At most two runs read from the bank at the same time, across all users. A further run waits for its turn in the order of the starts and shows as the login's current run while it waits. A run that still waits when the server stops is not started.
- Run one API server per database and per `config` volume. Runs and changes of a login, and changes of `config.yaml`, are kept apart only inside that process. A second server would overwrite the settings changes of the first.
- If another user tracks the same IBAN, that user gets a separate account with its own history. To keep one account with one history for both of you, make that user a co-owner before they track it, as described in [Sharing](api.md#sharing).

Imports:

- Before the first sync, nothing can check a first read from a file against FinTS. The first sync reads the import's last day again and matches its bookings by booking date, value date, amount and currency.
- If FinTS then does not return every booking the file had on that day with the same four values, every later sync ends the account's read with `committedBookingMissing`. This lasts until the account's last owner removes it with `DELETE /api/accounts/:id`, which deletes its history, and tracks it again.
- Whether ING's CSV export and FinTS agree has not been checked against a real account yet.
- Until the first sync, the bookings on the import's last day keep the texts from the file. The first sync replaces them with the texts FinTS reports.
- The format follows one ING Girokonto export. If ING changes its columns, imports answer `importUnreadable` until the app follows the change.

## How sync works

This section explains why a sync behaves as it does. You do not need it to use a bank login.

### What a sync saves

`syncAccount` saves these together in one database transaction: the bookings in the window, the booked balance, the statement's closing balance on the window end, the new checkpoint and the account's pending entries. Bookings are stored as an insert-or-update by `id`. If something goes wrong, the stored state is one of these:

| What went wrong | Result | Stored state |
| --- | --- | --- |
| The database refuses the writes | `deliveryFailed` | Neither the bookings, the checkpoint nor the saved pending entries change. |
| The connection is lost or the final COMMIT fails | `failed` with `stateWriteFailed`; the next run returns `recoveryRequired` with `interruptedRun` | Unknown. Follow [Interrupted runs](#interrupted-runs). |
| The reader throws | `failed` with `readerThrew` | Nothing is saved, and the checkpoint stays. |
| The process stops during a read | The next sync returns `recoveryRequired` | The database keeps a record of the unfinished run. Follow [Interrupted runs](#interrupted-runs). |

After `deliveryFailed`, retry the same window:

- Retrying with the same bookings in the same order assigns the same IDs.
- Once a checkpoint exists, a window that starts after it returns `incomplete` with `windowSkipsCheckpoint`. Before the first successful sync, nothing enforces this.
- Retry before the window start lies more than 88 days before today, the earliest day a sync asks for.

### How bookings are matched

A sync reads the checkpoint day again, so it has to recognise bookings it already stored. It matches them by booking date, value date, amount and currency, because the description and the bank reference can change. It updates changed descriptions, bank references and counterparty names under the matched ID.

- **Same key:** bookings with the same four values get distinct IDs. Sync matches unchanged text first, then assigns the remaining IDs in read order. If two same-key bookings both change text, their IDs can swap.
- **Replaced booking:** if a different booking replaces one with the same key, sync can treat that as a text edit.
- **Account key:** IDs also depend on the account key. Use a stable key that no other account in the same database uses.
- **Counterparty:** the reader keeps the counterparty name of booked entries when the statement names one (MT940 `?32` and `?33`, camt `Cdtr` or `Dbtr` name). Whether ING fills it has not been checked.

### How far back a sync reads

The reader accepts closed booking dates within the period the bank advertises, counting today as its first day: for 90 days, the earliest day it accepts is 89 days before today. Sync asks for one day less, from at most 88 days before today. A first sync that started 89 days back failed with `unexpectedBankAnswer` late in the evening, while the same start passed during the day, and ING does not document when its lookback moves to the next day.

[ING's FinTS help](https://www.ing.de/hilfe/log-in/fints/) distinguishes this 90-day transaction lookback of the Girokonto from the separate requirement to log in to online banking every 90 days.

### What the reader accepts

The reader accepts MT940 and CAMT.052.001.08 statements that identify the requested account, reconcile their booked balances and cover the requested end date.

What it refuses, and what it takes as complete:

- **Line lengths:** in MT940 and MT942, each entry line must keep the SWIFT field lengths, at most 16 characters for the customer reference and for the bank reference, and at most 34 for the one supplementary line. A longer line is refused instead of read as an entry, because a bank can wrap the payer's remittance text so that it starts a line of its own.
- **Unreadable statement:** if the banking library cannot parse an account's statement or its list of pending entries, that account ends with `statementUnreadable`, nothing is saved for it and its checkpoint stays. The run still reads the login's other accounts and depots.
- **Period without bookings:** ING answers it with code 3010 and a statement without bookings, which counts as complete. Code 3010 without such a statement still fails the read. A later balance does not prove that missing statement days were empty.
- **Pending entries:** the reader also checks the list of pending entries that can come with a statement (MT942, or camt.052 entries with status `PDNG`). A damaged pending list fails that account's read.
- **Size:** the reader refuses an answer with more than 1000 segments, more than 200 account entries or more than 16 TAN method segments before it works on it. During login this is `loginReplyUnreadable`, which halts authentication, and otherwise `replyMalformed`. An answer over 4 MiB is refused as well, with `loginReplyUnreadable` during login and otherwise `transportFailed`.

### When a login is halted

ING locks the online access after repeated wrong PINs, so some answers stop every further sign-in and others do not:

- A `9xxx` reply during login that answers the reader's own login message halts authentication, and so does an unreadable login reply. The codes 9340, 9930, 9941 and 9942 halt it in an answer to any later message too.
- A refusal that the reader cannot match to its message ends as `replyUncorrelated` and does not halt.
- If approval is required, the reader stops without submitting or polling for a TAN.

Sync does not try again until the halt is lifted, as described in [Authentication halt](#authentication-halt).

### How the scheduled sync queues logins

Every minute the server looks at the logins it may sync and puts each login whose time has come since its last look into one queue. It starts the queued logins one after the other and waits for each run to end before it starts the next, so logins with the same time run in turn.

- **Changed while it waits:** before each start the server checks the login again. A login that was halted, whose holder was disabled, or whose automatic sync was switched off meanwhile is not started. A run that has already started finishes.
- **New time while it waits:** the login keeps its place in the queue when the new time comes while it still waits, and also when the new time lies between its old time and the server's last look. Any other new time removes it from the queue, and it is queued again when that time comes.
- **Database outage:** if the server cannot read its bank logins, it tries again at the next minute, and logins already in the queue stay there. Once the database answers, the server starts every login whose time passed since its last successful look, at most 24 hours back, so a short outage delays a login instead of skipping it for the day.
- **Server stop:** when the server stops, it starts no further login.

A successful read alone does not prove unattended sync. To check a new setup, compare the first read with your bank, then compare again after a scheduled run has read a new booking.
