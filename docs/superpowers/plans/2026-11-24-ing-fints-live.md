# ING FinTS Live Adapter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an opt-in, read-only ING Deutschland `FinTSTransport` and `ReadAccount`, without changing how the synthetic verifier or suite runs.

**Architecture:** The HTTP transport only handles the fixed ING endpoint and wire representation. The ING reader uses the patched SDK for dialogue and parsing, and adds account, result and completeness checks at the wire seam. `syncAccount` and `LocalStateStore` remain the only owners of reconciliation and committed checkpoints.

**Tech Stack:** Bun 1.4.4, TypeScript, patched `lib-fints` 1.5.3, Bun tests, project Nix shell.

**Spec:** [Read-only ING FinTS adapter](../specs/2026-11-24-ing-fints-live-design.md).

## Global constraints

- Work on `feat/ing-fints-live` from merged `main` at `f16f4dd`. Preserve unrelated work. Do not commit, push or merge without authorization.
- Run verification as `agent` on `nix-workspace` after checking host, user and project path. Use an offline Nix shell, cached locked dependencies, and host-local private temporary state. Do not run a banking request, use real credentials, or install a new dependency.
- ING read only: `https://fints.ing.de/fints/`, FinTS 3.0, EUR, one account, no payment orders, no TAN submission or polling, no raw wire or credentials in logs/errors/state. Do not add a CLI, scheduler, deployment, or CI secrets.
- Keep the existing synthetic test paths and command unchanged. No real statements or identifiers in fixtures. Do not change `syncAccount`'s result contract.

## Review focus

- Verify bound enforcement on an oversized streamed response even without Content-Length (Task 1).
- Verify that a bank-supplied alternate URL and a saved token for another account cannot redirect or initiate a credential-bearing fetch (Tasks 1–2).
- Verify that a 3040 continuation followed by a challenge, duplicate marker or a missing payload cannot complete, even if the SDK returns a successful first response (Task 2).
- Verify that `3010` alone is not treated as no activity and that booked balances do not accidentally use the available balance (Task 2).
- Verify that halt state and overlap behavior survive fresh processes using a private test state directory (Task 3).

---

### Task 1: Implement bounded HTTPS wire exchange

**Files:** Create `backend/src/banking/fints/ing-transport.ts`, `backend/tests/ing-transport.test.ts`.

**Produces:** `ingFinTsUrl`, `createIngTransport(fetchResponse?: (url: string, init: RequestInit) => Promise<Response>): FinTSTransport`.

- [ ] Write tests with a stub fetch: assert the exact URL, `POST`, `text/plain`, body base64 of Latin-1, `redirect: 'error'`, abort signal, and Latin-1 decoding. Assert one call on status/timeout failure, zero for nonmatching URLs or non-Latin-1 requests, and generic no-cause errors for malformed base64, response stream failure and limits (including no Content-Length).
- [ ] Run `bun test --no-env-file tests/ing-transport.test.ts` from `backend/`; confirm red on the missing implementation.
- [ ] Implement streaming response-size enforcement, a single deadline covering headers and body, and both encoded/decoded limits. Use 256 KiB max request, 4 MiB max decoded reply and a 20-second deadline. Decode base64 strictly after removing only ASCII whitespace. Abort/cancel on failure; close over `globalThis.fetch` only when the caller constructs a transport without a stub. Keep bank-controlled values and underlying exceptions out of the error.
- [ ] Rerun the focused tests; all pass, then run typecheck.

### Task 2: Implement one-account ING reader

**Files:** Create `backend/src/banking/fints/ing-reader.ts`, `backend/src/banking/fints/ing-statements.ts`, `backend/tests/ing-reader.test.ts` and `backend/tests/fixtures/ing-wire.ts`. Extract identical date and amount helpers from `backend/src/banking/fints/reader.ts` only if useful; keep fixture-only policy local to that reader.

**Consumes:** `ingFinTsUrl` and injected `FinTSTransport`. **Produces:** `createIngReader(profile: IngProfile, exchange: FinTSTransport, clock?: () => Date): ReadAccount`, where `IngProfile` has readonly `accountKey`, `iban`, `productId`, `userId`, `pin` strings. The caller controls credential provisioning; neither factory reads environment variables or connects on construction.

- [ ] Write SDK wire tests for first synchronization and a second run with its previous session: expect `HKSYN` only on the first run; verify HKVVB has the caller's ID; select the matching EUR IBAN from multiple accounts. Test wrong-account reply, tampered/cross-account token, invalid date ranges, and unknown auth refusal. Use synthetic canaries for credential, metadata and response-text leakage. The expected balance comes independently from HISAL, not from re-reading the statement closing amount.
- [ ] Add wire tests for MT940 and supported CAMT, multi-page reads, exact signed minor amounts, separate booking/value dates, legitimate equal bookings, pending exclusion, an explicitly complete empty result, and no result on bare `3010`, malformed data, missing/trailing pages, ambiguous dates, wrong account or a later-page challenge/rejection. Include a syntactically valid balance mismatch in the independently reconciled statement and a separate unrelated balance cutoff that must not be compared.
- [ ] Run `bun test --no-env-file tests/ing-reader.test.ts`; confirm red on the missing implementation.
- [ ] Validate configuration and requested window before exchange. Bind a versioned, bounded session string to the selected IBAN, account key, user, product ID and bank; persist the bank-issued system ID but no PIN, IBAN, login ID, messages, account-holder names, raw BPD/UPD or TAN material. Re-discover bank/account capabilities using a new SDK instance and the retained system ID; never silently fall back to a new identity. Use documented ING BLZ `50010517` and default customer identification, without a separate customer ID. Pin the effective endpoint when the SDK refreshes BPD. Refuse ambiguous account/capability metadata. Choose a supported `HKCAZ` or `HKKAZ` order before sending it, with no retry/fallback after a read starts.
- [ ] Restrict outbound SDK orders to signed initialization/synchronization, read-only SEPA account identification when advertised, one-account statements/balance and dialogue end. Check framing, dialogue, correlation to requested segments, account identity, return-code outcome and finality on each reply, including after initialization. Treat a challenge as `actionRequired`, explicit rejection as `failed` with `authRejected: true`, uncertainty during statement read as `incomplete`, and other failures as sanitized `failed`. Limit continuation count and refuse repeated/missing/mismatched markers. For completeness use authenticated, order-correlated success, valid final statement/coverage evidence and exact ledger reconciliation, rather than requiring synthetic summary fields where the specification does not. Do not treat an SDK success flag or ambiguous bank warning as evidence of emptiness. When the SDK patch needs a narrowly scoped parser extension for a real FinTS shape, retain strict parse/count/reconciliation evidence and cover the same shape with a synthetic wire fixture before changing the patch.
- [ ] Require a fresh enough bank-reported booked balance date and derive `observedAt` from receipt, not a fabricated bank timestamp. Use the booked balance, never a noted/available balance. Do not equate date-only balances taken at different cutoffs. Validate closed ranges against ING's documented Girokonto lookback using Berlin calendar dates; do not infer a missing booking date from a value date. Rerun the focused suite and typecheck.

### Task 3: Verify the public path and document the limits

**Files:** Create `backend/tests/ing-restart.test.ts` and `backend/tests/fixtures/ing-process.ts`. Update the affected statements in `README.md` and `AGENTS.md` only.

- [ ] Test the composed path without network: fake fetch → live HTTP adapter → actual SDK → ING reader → `syncAccount`. Use independent Bun processes sharing private local state. Expect `2, 1, 0` additions across baseline, overlap and replay; an auth rejection must halt the next process without a fetch; incomplete/challenged reads must not advance the checkpoint. Capture exact output and test for absence of synthetic canaries. Keep existing offline checks unchanged.
- [ ] Document the backend factories, explicit owner-local credential provisioning, limits of the supported bank reply shapes, and the 90-day renewal/lookback distinction. Keep the synthetic CLI documented as synthetic-only. Note that a separately authorized owner-local comparison and fresh-process repeat remain necessary.
- [ ] From the checked `nix-workspace` host, run `bun install --offline --no-env-file --frozen-lockfile --ignore-scripts`, `bun run --no-env-file typecheck`, `bun test --no-env-file` and `bun run --no-env-file verify:fints --mode=synthetic`. The tests and CLI use no live config. Check `git diff --check`, confirm the original offline suite is still present, inspect added files as well as tracked diffs, and obtain an independent review before branch handoff.
