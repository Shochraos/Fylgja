import { z } from 'zod';
import { colourSchemes, locales, startPages, themes, weekStarts } from '../preferences/preference-values';
import { histories } from '../preferences/view-options';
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

export const preferenceChangeBody = z.record(z.string(), z.unknown());

export const viewOptionsBody = z.record(z.string(), z.unknown());

export const changedPreferencesResponse = z.object({ preferences: preferencesResponse });

export const viewPageParam = z.object({ page: z.enum(viewPages) });

const dashboardOptionsResponse = z.object({
  panelOpen: z.boolean(),
  trendAccounts: z.array(z.uuid()).nullable(),
  showProjection: z.boolean(),
  compareLastMonth: z.boolean(),
  shadeWeekends: z.boolean(),
  countInvestments: z.boolean(),
  subtractCreditCards: z.boolean(),
  history: z.enum(histories),
  sections: z.object({ recentTransactions: z.boolean(), comingUp: z.boolean() }),
});

const categoriesOptionsResponse = z.object({
  panelOpen: z.boolean(),
  groupSmallShares: z.boolean(),
  includePending: z.boolean(),
});

export const viewOptionsResponse = z.object({ options: z.union([dashboardOptionsResponse, categoriesOptionsResponse]) });
