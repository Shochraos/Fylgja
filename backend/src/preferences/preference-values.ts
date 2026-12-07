export const locales = ['en-DE', 'en-GB', 'en-US', 'de-DE'] as const;

export const weekStarts = ['monday', 'sunday'] as const;

export const themes = ['system', 'light', 'dark'] as const;

export const colourSchemes = ['mono', 'kanagawa', 'catppuccin', 'nord', 'gruvbox', 'rose-pine', 'petrol'] as const;

export const startPages = ['dashboard', 'categories', 'forecast'] as const;

export type Preferences = {
  readonly locale: (typeof locales)[number];
  readonly weekStart: (typeof weekStarts)[number];
  readonly theme: (typeof themes)[number];
  readonly colourScheme: (typeof colourSchemes)[number];
  readonly startPage: (typeof startPages)[number];
  readonly hideAmounts: boolean;
  readonly compactTables: boolean;
};

export const defaultPreferences: Preferences = {
  locale: 'en-DE',
  weekStart: 'monday',
  theme: 'system',
  colourScheme: 'mono',
  startPage: 'dashboard',
  hideAmounts: false,
  compactTables: false,
};
