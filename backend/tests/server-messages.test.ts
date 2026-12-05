import { expect, test } from 'bun:test';
import { serverMessages } from '../src/http/server-messages';
import { setupMessages } from '../src/live-check/settings';

test('reuses the live check texts for store settings', () => {
  for (const problem of [
    'databasePasswordMissing',
    'databasePortInvalid',
    'databaseSettingInvalid',
    'sessionKeyMissing',
    'sessionKeyInvalid',
    'databaseUnavailable',
    'productIdInvalid',
  ] as const) {
    expect(serverMessages[problem]).toBe(setupMessages[problem]);
  }
});

test('names the variable for each server setting problem', () => {
  expect(serverMessages.publicUrlInvalid).toContain('FINANCE_TRACKER_PUBLIC_URL');
  expect(serverMessages.trustedProxyInvalid).toContain('FINANCE_TRACKER_TRUSTED_PROXY');
  expect(serverMessages.portInvalid).toContain('FINANCE_TRACKER_PORT');
  expect(serverMessages.syncTimeInvalid).toBe('FINANCE_TRACKER_SYNC_TIME must be HH:MM (24-hour, Europe/Berlin) or off.');
});
