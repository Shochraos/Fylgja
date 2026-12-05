import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow } from '../../src/banking/fints/fake-ing-bank';
import { createIngReader, ingBankCode, ingCurrency } from '../../src/banking/fints/ing-reader';
import { createIngTransport } from '../../src/banking/fints/ing-transport';
import { syncAccount } from '../../src/banking/sync';
import { deriveSessionKey } from '../../src/crypto/session-key';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { readDatabaseSettings } from '../../src/storage/database-settings';
import { PostgresAccountStore } from '../../src/storage/postgres-account-store';

const database = readDatabaseSettings(process.env);
const scenario = process.argv[2] as IngScenario | undefined;
const invalidBodyFor = process.argv[3];
const sessionKey = await deriveSessionKey(process.env.FINANCE_TRACKER_SESSION_KEY);
if (typeof database === 'string' || !scenario || typeof sessionKey === 'string') throw new Error('Missing test fixture options');

globalThis.fetch = new Proxy(globalThis.fetch, {
  apply() {
    throw new Error('Network access is disabled for this fixture');
  },
});
const bank = fakeIngBank(scenario);
let calls = 0;
const transport = createIngTransport(async (url, request) => {
  calls++;
  if (request.method !== 'POST' || typeof request.body !== 'string') throw new Error('Invalid fixture request');
  const reply = await bank.exchange(url, Buffer.from(request.body, 'base64').toString('latin1'));
  if (invalidBodyFor && bank.seen.at(-1) === invalidBodyFor) return new Response('Q!Q=');
  return new Response(Buffer.from(reply, 'latin1').toString('base64'));
});
const db = openDatabase(database);
const account = { accountKey: fakeIng.accountKey, bankCode: ingBankCode, iban: fakeIng.iban, currency: ingCurrency };
const result = await syncAccount(
  new PostgresAccountStore(db, sessionKey, account),
  fakeWindow,
  createIngReader(fakeIng, transport, fakeNow),
);
await closeDatabase(db);
console.log(
  JSON.stringify({
    kind: result.kind,
    calls,
    synchronized: bank.seen.includes('HKSYN'),
    ...(result.kind === 'complete'
      ? { added: result.added, bookings: result.bookings.length }
      : 'reason' in result
        ? { reason: result.reason }
        : {}),
  }),
);
