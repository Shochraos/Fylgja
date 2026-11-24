# Read-only ING FinTS adapter

Finance Tracker needs a real ING reader to find out whether an overlapping transaction sync can run in a fresh process without interaction. This change supplies the adapter. It does not run that experiment or establish that unattended sync works.

## Approach

Use separate ING and synthetic adapters at the existing `ReadAccount` seam. Both use the pinned `lib-fints` client and the same sync and checkpoint logic. Share pure validators where the rules really match; do not make the live reader inherit the fixture's fixed system ID, endpoint, timestamps, or response shapes. Switching only the URL would preserve those assumptions. Reimplementing FinTS would duplicate the SDK's signing, message encoding, and dialogue machinery without improving compatibility evidence.

## Behavior

- The ING `FinTSTransport` connects only to `https://fints.ing.de/fints/`. It uses normal TLS validation, allows no redirects or automatic retries, and bounds requests and responses. It does not log wire data or include it in errors.
- The ING `ReadAccount` takes the registered product ID and login inputs from its local caller. It selects one configured EUR account, reads booked transactions and the booked balance, and keeps only the metadata needed for a fresh process. It neither initiates payments nor submits or polls for TANs.
- A challenge returns `actionRequired`. Rejected authentication stops the read and uses the existing halt behavior. Missing continuation pages, uncertain statement coverage, inconsistent account identity, and malformed data cannot produce a complete batch. Money remains exact; pending entries do not become bookings.
- The synthetic verifier, fixture accounts and offline suite stay usable without any live configuration. New tests run the patched SDK against invented wire replies and exercise the HTTPS adapter with a fake fetch. No real statements or credentials become fixtures.

## Limits

No live CLI, scheduler, dashboard, database work, or historical backfill in this change. No ING connection or credential use during development or verification. Before claiming unattended support, run a separately authorized owner-local check: compare a complete booked period and a like-for-like balance in online banking, then check that a fresh process adds a new booking once in an overlapping period. [ING's FinTS help](https://www.ing.de/hilfe/log-in/fints/) says that online banking login is still required every 90 days and gives a separate 90-day lookback for Girokonto FinTS reads.
