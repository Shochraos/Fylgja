import { expect, test } from 'bun:test';
import { serverMessages } from '../../src/http/server-messages';
import { setupMessages } from '../../src/live-check/settings';

test('reuses the live check texts for store settings', () => {
  for (const problem of [
    'databasePasswordMissing',
    'databasePortInvalid',
    'databaseSettingInvalid',
    'sessionKeyMissing',
    'sessionKeyInvalid',
    'databaseUnavailable',
  ] as const) {
    expect(serverMessages[problem]).toBe(setupMessages[problem]);
  }
});

test('names the variable for each server setting problem', () => {
  expect(serverMessages.publicUrlInvalid).toContain('FINANCE_TRACKER_PUBLIC_URL');
  expect(serverMessages.trustedProxyInvalid).toContain('FINANCE_TRACKER_TRUSTED_PROXY');
});

test('has no message for the removed port, sync time and product ID variables', () => {
  expect(Object.keys(serverMessages)).not.toContain('portInvalid');
  expect(Object.keys(serverMessages)).not.toContain('syncTimeInvalid');
  expect(Object.keys(serverMessages)).not.toContain('productIdInvalid');
  for (const message of Object.values(serverMessages)) {
    expect(message).not.toContain('FINANCE_TRACKER_PORT');
    expect(message).not.toContain('FINANCE_TRACKER_SYNC_TIME');
    expect(message).not.toContain('FINANCE_TRACKER_PRODUCT_ID');
  }
});
