import { describe, expect, test } from 'bun:test';
import { colourSchemes, defaultPreferences, locales, startPages, themes, weekStarts } from '../../src/preferences/preference-values';

describe('preference values', () => {
  test('lists the allowed values in their fixed order', () => {
    expect(locales).toEqual(['en-DE', 'en-GB', 'en-US', 'de-DE']);
    expect(weekStarts).toEqual(['monday', 'sunday']);
    expect(themes).toEqual(['system', 'light', 'dark']);
    expect(colourSchemes).toEqual(['mono', 'kanagawa', 'catppuccin', 'nord', 'gruvbox', 'rose-pine', 'petrol']);
    expect(startPages).toEqual(['dashboard', 'categories', 'forecast']);
  });

  test('defaults every preference', () => {
    expect(defaultPreferences).toEqual({
      locale: 'en-DE',
      weekStart: 'monday',
      theme: 'system',
      colourScheme: 'mono',
      startPage: 'dashboard',
      hideAmounts: false,
      compactTables: false,
    });
  });
});
