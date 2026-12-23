import { z } from 'zod';
import { colourSchemes, locales, startPages, themes, weekStarts } from '../preferences/preference-values';
import { viewOptionsSchema } from '../preferences/view-options';
import { viewPages } from '../preferences/view-pages';

export const preferencesResponse = z.object({
  locale: z.enum(locales),
  weekStart: z.enum(weekStarts),
  theme: z.enum(themes),
  colourScheme: z.enum(colourSchemes),
  startPage: z.enum(startPages),
  hideAmounts: z.boolean(),
  compactTables: z.boolean(),
});

export const changedPreferencesResponse = z.object({ preferences: preferencesResponse });

export const viewPageParam = z.object({ page: z.enum(viewPages) });

export const viewOptionsResponse = z.object({ options: viewOptionsSchema });

const layoutCardResponse = z.object({
  id: z.string(),
  type: z.string(),
  x: z.number().int(),
  y: z.number().int(),
  w: z.number().int(),
  step: z.number().int(),
  h: z.number().int().optional(),
  account: z.string().optional(),
  depot: z.string().optional(),
  category: z.string().optional(),
});

export const cardLayoutSchema = z.object({ cards: z.array(layoutCardResponse), narrow: z.array(z.string()) });

export const viewOptionsReadResponse = z.object({ options: viewOptionsSchema, defaultLayout: cardLayoutSchema });
