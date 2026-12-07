import { z } from 'zod';
import { colourSchemes, locales, type Preferences, startPages, themes, weekStarts } from './preference-values';

export const preferenceChangeSchema = z.strictObject({
  locale: z.enum(locales).exactOptional(),
  weekStart: z.enum(weekStarts).exactOptional(),
  theme: z.enum(themes).exactOptional(),
  colourScheme: z.enum(colourSchemes).exactOptional(),
  startPage: z.enum(startPages).exactOptional(),
  hideAmounts: z.boolean().exactOptional(),
  compactTables: z.boolean().exactOptional(),
});

export type PreferenceChange = { readonly change: Partial<Preferences> } | { readonly reason: 'preferencesInvalid' };

export function parsePreferenceChange(input: Record<string, unknown>): PreferenceChange {
  const parsed = preferenceChangeSchema.safeParse(input);
  if (!parsed.success || Object.keys(parsed.data).length === 0) return { reason: 'preferencesInvalid' };
  return { change: parsed.data };
}
