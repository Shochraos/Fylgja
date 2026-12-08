import { expect, test } from 'bun:test';
import { configPathFrom } from '../../src/config/app-config';

test('uses /config/config.yaml when FINANCE_TRACKER_CONFIG_FILE is unset', () => {
  expect(configPathFrom({})).toBe('/config/config.yaml');
});

test('uses /config/config.yaml when FINANCE_TRACKER_CONFIG_FILE is empty', () => {
  expect(configPathFrom({ FINANCE_TRACKER_CONFIG_FILE: '' })).toBe('/config/config.yaml');
});

test('uses the path from FINANCE_TRACKER_CONFIG_FILE', () => {
  expect(configPathFrom({ FINANCE_TRACKER_CONFIG_FILE: '/tmp/ft/settings.yaml' })).toBe('/tmp/ft/settings.yaml');
});
