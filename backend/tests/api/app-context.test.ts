import { describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import type { FinTSTransport } from 'lib-fints';
import { fakeIng } from '../../src/banking/fints/fake-ing-bank';
import type { AppContext } from '../../src/http/app-context';
import { bankLogins, depots } from '../../src/storage/schema';
import { withAppContext } from '../fixtures/api-server';
import { databaseAvailable } from '../fixtures/test-database';

function countingTransport() {
  let built = 0;
  const refuse: FinTSTransport = () => Promise.reject(new Error('offline'));
  return {
    transport: () => {
      built += 1;
      return refuse;
    },
    built: () => built,
  };
}

async function storedLogin(app: AppContext): Promise<string> {
  const id = crypto.randomUUID();
  await app.db.insert(bankLogins).values({ id, loginKey: id, bankCode: '50010517', updatedAt: new Date() });
  expect(await app.bankCredentials.save(id, { username: fakeIng.userId, pin: fakeIng.pin }, new Date())).toBe('saved');
  return id;
}

async function lastResult(app: AppContext, loginId: string) {
  const [row] = await app.db
    .select({ result: bankLogins.lastRunResult, reason: bankLogins.lastRunReason })
    .from(bankLogins)
    .where(eq(bankLogins.id, loginId));
  return row;
}

describe.skipIf(!databaseAvailable)('createAppContext', () => {
  test('the runner runs a job with the injected transport and product ID', async () => {
    const bank = countingTransport();
    await withAppContext(
      async (app) => {
        const loginId = await storedLogin(app);
        await app.db
          .insert(depots)
          .values({ depotKey: 'wired-depot', bankCode: '50010517', depotNumber: '0000000045', loginId, createdAt: new Date() });
        expect(app.runner.start(loginId, 'sync')).toBe('started');
        expect(app.runner.start(loginId, 'listing')).toBe('runInProgress');
        await app.runner.settle(10_000);
        expect(app.runner.running(loginId)).toBeUndefined();
        expect(bank.built()).toBe(1);
        expect(await lastResult(app, loginId)).toEqual({ result: 'failed', reason: 'transportFailed' });
      },
      { bankTransport: bank.transport, config: { productId: fakeIng.productId } },
    );
  });

  test('without a product ID a run records bankAccessUnconfigured and builds no transport', async () => {
    const bank = countingTransport();
    await withAppContext(
      async (app) => {
        const loginId = await storedLogin(app);
        expect(app.runner.start(loginId, 'listing')).toBe('started');
        await app.runner.settle(10_000);
        expect(bank.built()).toBe(0);
        expect(await lastResult(app, loginId)).toEqual({ result: 'bankAccessUnconfigured', reason: null });
      },
      { bankTransport: bank.transport },
    );
  });

  test('a product ID saved to the config applies to the next run without a new context', async () => {
    const bank = countingTransport();
    await withAppContext(
      async (app) => {
        const loginId = await storedLogin(app);
        expect(app.runner.start(loginId, 'listing')).toBe('started');
        await app.runner.settle(10_000);
        expect(await lastResult(app, loginId)).toEqual({ result: 'bankAccessUnconfigured', reason: null });
        expect(await app.config.update((current) => ({ ...current, productId: fakeIng.productId }))).toBe('saved');
        expect(app.runner.start(loginId, 'listing')).toBe('started');
        await app.runner.settle(10_000);
        expect(bank.built()).toBe(1);
        expect(await lastResult(app, loginId)).toEqual({ result: 'failed', reason: 'transportFailed' });
      },
      { bankTransport: bank.transport },
    );
  });
});
