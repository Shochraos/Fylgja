import { expect, test } from 'bun:test';
import type { FinTSTransport } from 'lib-fints';
import { FinTSClient, FinTSConfig } from 'lib-fints';
import { fakeExtraAccounts, fakeIng, fakeIngBank, type IngScenario } from '../../src/banking/fints/fake-ing-bank';
import { ingBankCode } from '../../src/banking/fints/ing-account-match';
import { awaitsSepaDiscovery, listingAwaitsSepaDiscovery } from '../../src/banking/fints/ing-bank-parameters';
import { ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import { untracked } from '../../src/banking/fints/library-calls';

async function synchronizedConfig(scenario: IngScenario, sepaPermission?: string) {
  const bank = fakeIngBank(scenario);
  const exchange: FinTSTransport = async (url, wire) => {
    const original = await bank.exchange(url, wire);
    if (sepaPermission === undefined) return original;
    const reply = original.replaceAll(':HKSPA:N', sepaPermission);
    return reply.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(reply.length).padStart(12, '0')}`);
  };
  const config = FinTSConfig.forFirstTimeUse(fakeIng.productId, '1', ingFinTsUrl, ingBankCode, fakeIng.userId, fakeIng.pin);
  await new FinTSClient(config, exchange).synchronize();
  return config;
}

const giro = fakeIng.iban;
const listed = fakeExtraAccounts.listed.iban;
const discovered = fakeExtraAccounts.discovered.iban;

test.each([
  ['only IBANs the UPD lists', [giro, listed], false],
  ['one listed and one missing IBAN', [giro, discovered], true],
  ['only a missing IBAN', [discovered], true],
  ['no configured IBAN', [], false],
] as const)('read discovery with %s', async (_name, ibans, expected) => {
  const config = await synchronizedConfig('several-accounts');
  expect(awaitsSepaDiscovery(config, ibans, untracked)).toBe(expected);
});

test('read discovery is not needed once every entry carries SEPA details', async () => {
  const config = await synchronizedConfig('several-accounts');
  for (const account of config.bankingInformation.upd?.bankAccounts ?? []) account.isSepaAccount = false;
  expect(awaitsSepaDiscovery(config, [discovered], untracked)).toBe(false);
  expect(listingAwaitsSepaDiscovery(config, untracked)).toBe(false);
});

test('read discovery needs HKSPA in the bank parameters', async () => {
  const config = await synchronizedConfig('several-accounts', '');
  expect(awaitsSepaDiscovery(config, [discovered], untracked)).toBe(false);
});

test.each([
  ['HKSPA allowed without TAN', 'several-accounts', undefined, true],
  ['HKSPA with a TAN', 'several-accounts', ':HKSPA:J', false],
  ['HKSPA not advertised', 'several-accounts', '', false],
  ['every entry with an IBAN', 'initial', undefined, false],
] as const)('listing discovery with %s', async (_name, scenario, permission, expected) => {
  const config = await synchronizedConfig(scenario, permission);
  expect(listingAwaitsSepaDiscovery(config, untracked)).toBe(expected);
});
