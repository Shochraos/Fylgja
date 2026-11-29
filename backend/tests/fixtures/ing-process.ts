import { createIngReader } from '../../src/banking/fints/ing-reader';
import { createIngTransport } from '../../src/banking/fints/ing-transport';
import { LocalStateStore } from '../../src/banking/state-store';
import { syncAccount } from '../../src/banking/sync';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow } from '../../src/banking/fints/fake-ing-bank';
import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';

const directory = process.argv[2];
const scenario = process.argv[3] as IngScenario | undefined;
if (!directory || !scenario) throw new Error('Missing test fixture options');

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
  return new Response(Buffer.from(reply, 'latin1').toString('base64'));
});
const result = await syncAccount(new LocalStateStore(directory), fakeWindow, createIngReader(fakeIng, transport, fakeNow), () => {});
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
