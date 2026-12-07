import { z } from 'zod';
import { colourSchemes, locales, startPages, themes, weekStarts } from '../preferences/preference-values';

export const newUserBody = z.object({
  username: z.unknown().optional(),
  password: z.unknown().optional(),
  displayName: z.unknown().optional(),
});

export const loginBody = z.object({ username: z.unknown().optional(), password: z.unknown().optional() });

export const passwordBody = z.object({ current: z.unknown().optional(), next: z.unknown().optional() });

export const userResponse = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  isAdmin: z.boolean(),
  mustChangePassword: z.boolean(),
  hasPassword: z.boolean(),
  passwordChangedAt: z.iso.datetime().nullable(),
});

export const signedInResponse = z.object({ user: userResponse });

export const preferencesResponse = z.object({
  locale: z.enum(locales),
  weekStart: z.enum(weekStarts),
  theme: z.enum(themes),
  colourScheme: z.enum(colourSchemes),
  startPage: z.enum(startPages),
  hideAmounts: z.boolean(),
  compactTables: z.boolean(),
});

export const meResponse = z.object({ user: userResponse, hasPhoto: z.boolean(), preferences: preferencesResponse });

export const authOptionsResponse = z.object({
  registration: z.boolean(),
  oidc: z.object({ label: z.string() }).nullable(),
});
