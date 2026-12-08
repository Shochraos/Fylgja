import { describe, expect, test } from 'bun:test';
import { parsePreferenceChange } from '../../src/preferences/preference-change';
import { colourSchemes, locales, startPages, themes, weekStarts } from '../../src/preferences/preference-values';

const refused = { reason: 'preferencesInvalid' } as const;

const allowed: [string, readonly unknown[]][] = [
  ['locale', locales],
  ['weekStart', weekStarts],
  ['theme', themes],
  ['colourScheme', colourSchemes],
  ['startPage', startPages],
  ['hideAmounts', [true, false]],
  ['compactTables', [true, false]],
];

describe('parsePreferenceChange', () => {
  test.each(allowed.flatMap(([key, values]) => values.map((value) => [key, value] as const)))('accepts %s %p', (key, value) => {
    expect(parsePreferenceChange({ [key]: value })).toEqual({ change: { [key]: value } });
  });

  test.each<[string, unknown]>([
    ['locale', 'fr-FR'],
    ['weekStart', 'saturday'],
    ['theme', 'sepia'],
    ['colourScheme', 'solarized'],
    ['startPage', 'settings'],
    ['hideAmounts', 'true'],
    ['compactTables', 1],
    ['theme', undefined],
    ['locale', null],
  ])('refuses %s %p', (key, value) => {
    expect(parsePreferenceChange({ [key]: value })).toEqual(refused);
  });

  test('accepts several fields at once', () => {
    expect(parsePreferenceChange({ theme: 'dark', hideAmounts: true })).toEqual({ change: { theme: 'dark', hideAmounts: true } });
  });

  test('refuses an empty change', () => {
    expect(parsePreferenceChange({})).toEqual(refused);
  });

  test('refuses an unknown key even next to a valid one', () => {
    expect(parsePreferenceChange({ theme: 'dark', fontSize: 'large' })).toEqual(refused);
  });
});
