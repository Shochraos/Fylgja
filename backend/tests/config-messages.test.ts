import { expect, test } from 'bun:test';
import { configProblemMessage } from '../src/config/config-messages';

test('every problem has a fixed message', () => {
  expect(configProblemMessage({ kind: 'configUnreadable' })).toBe(
    'Could not read config.yaml. It must be a regular UTF-8 file of at most 64 KiB that the app can read.',
  );
  expect(configProblemMessage({ kind: 'configUnwritable' })).toBe(
    'Could not create config.yaml. The app needs write access to its directory.',
  );
  expect(configProblemMessage({ kind: 'configMissing' })).toBe('config.yaml does not exist yet. Start the app once to create it.');
  expect(configProblemMessage({ kind: 'configSyntaxInvalid' })).toBe('config.yaml is not valid YAML with settings at the top level.');
  expect(configProblemMessage({ kind: 'configKeyUnknown' })).toBe('config.yaml contains a setting the app does not know. Remove it.');
  expect(configProblemMessage({ kind: 'configVersionUnsupported' })).toBe('config.yaml has a version this app does not support.');
});

test('an invalid value names its path', () => {
  expect(configProblemMessage({ kind: 'configValueInvalid', path: 'sync.time' })).toBe(
    'config.yaml: sync.time is missing or has an invalid value.',
  );
  expect(configProblemMessage({ kind: 'configValueInvalid', path: 'oidc.clientSecret' })).toBe(
    'config.yaml: oidc.clientSecret is missing or has an invalid value.',
  );
});
