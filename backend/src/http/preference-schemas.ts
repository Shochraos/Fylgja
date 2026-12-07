import { z } from 'zod';
import { histories } from '../preferences/view-options';
import { viewPages } from '../preferences/view-pages';
import { preferencesResponse } from './auth-schemas';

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
