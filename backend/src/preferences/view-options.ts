import { z } from 'zod';
import { forecastMonths } from '../forecast/forecast-types';
import type { ViewPage } from './view-pages';

const maxTrendAccounts = 20;

const trendAccounts = z
  .array(z.guid())
  .min(1)
  .transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))])
  .pipe(z.array(z.guid()).min(1).max(maxTrendAccounts))
  .nullable();

const history = z.enum(['6m', '12m', '24m', 'all']);

const sections = z.strictObject({ recentTransactions: z.boolean(), comingUp: z.boolean() });

const dashboardSchema = z.strictObject({
  panelOpen: z.boolean(),
  trendAccounts,
  showProjection: z.boolean(),
  compareLastMonth: z.boolean(),
  shadeWeekends: z.boolean(),
  countInvestments: z.boolean(),
  subtractCreditCards: z.boolean(),
  history,
  sections,
});

const categoriesSchema = z.strictObject({
  panelOpen: z.boolean(),
  groupSmallShares: z.boolean(),
  includePending: z.boolean(),
});

const horizon = z.number().int().min(forecastMonths.min).max(forecastMonths.max);

const forecastSchema = z.strictObject({ panelOpen: z.boolean(), horizon });

export const viewOptionsSchema = z.union([dashboardSchema, categoriesSchema, forecastSchema]);

export type DashboardOptions = z.output<typeof dashboardSchema>;

export type CategoriesOptions = z.output<typeof categoriesSchema>;

export type ForecastOptions = z.output<typeof forecastSchema>;

type OptionsByPage = { dashboard: DashboardOptions; categories: CategoriesOptions; forecast: ForecastOptions };

export type ViewOptions<P extends ViewPage> = OptionsByPage[P];

export type ParsedViewOptions<P extends ViewPage> = { readonly options: ViewOptions<P> } | { readonly reason: 'viewOptionsInvalid' };

const schemas: { [P in ViewPage]: z.ZodType<ViewOptions<P>> } = {
  dashboard: dashboardSchema,
  categories: categoriesSchema,
  forecast: forecastSchema,
};

const defaults: { [P in ViewPage]: () => ViewOptions<P> } = {
  dashboard: () => ({
    panelOpen: true,
    trendAccounts: null,
    showProjection: true,
    compareLastMonth: true,
    shadeWeekends: true,
    countInvestments: true,
    subtractCreditCards: true,
    history: '12m',
    sections: { recentTransactions: true, comingUp: true },
  }),
  categories: () => ({ panelOpen: true, groupSmallShares: true, includePending: false }),
  forecast: () => ({ panelOpen: true, horizon: forecastMonths.fallback }),
};

export function defaultViewOptions<P extends ViewPage>(page: P): ViewOptions<P> {
  return defaults[page]();
}

export function parseViewOptions<P extends ViewPage>(page: P, input: unknown): ParsedViewOptions<P> {
  const parsed = schemas[page].safeParse(input);
  return parsed.success ? { options: parsed.data } : { reason: 'viewOptionsInvalid' };
}

type StoredFields = Readonly<Record<string, unknown>>;

function fieldsOf(value: unknown): StoredFields {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as StoredFields) : {};
}

function fieldOf<T>(schema: z.ZodType<T>, stored: StoredFields, key: string, fallback: T): T {
  if (!Object.hasOwn(stored, key)) return fallback;
  const parsed = schema.safeParse(stored[key]);
  return parsed.success ? parsed.data : fallback;
}

function readableOnly(ids: string[] | null, readable: ReadonlySet<string>): string[] | null {
  const kept = ids?.filter((id) => readable.has(id)) ?? [];
  return kept.length === 0 ? null : kept;
}

function readDashboard(stored: StoredFields, readable: ReadonlySet<string>): DashboardOptions {
  const fallback = defaultViewOptions('dashboard');
  const storedSections = fieldsOf(stored.sections);
  return {
    panelOpen: fieldOf(z.boolean(), stored, 'panelOpen', fallback.panelOpen),
    trendAccounts: readableOnly(fieldOf(trendAccounts, stored, 'trendAccounts', fallback.trendAccounts), readable),
    showProjection: fieldOf(z.boolean(), stored, 'showProjection', fallback.showProjection),
    compareLastMonth: fieldOf(z.boolean(), stored, 'compareLastMonth', fallback.compareLastMonth),
    shadeWeekends: fieldOf(z.boolean(), stored, 'shadeWeekends', fallback.shadeWeekends),
    countInvestments: fieldOf(z.boolean(), stored, 'countInvestments', fallback.countInvestments),
    subtractCreditCards: fieldOf(z.boolean(), stored, 'subtractCreditCards', fallback.subtractCreditCards),
    history: fieldOf(history, stored, 'history', fallback.history),
    sections: {
      recentTransactions: fieldOf(z.boolean(), storedSections, 'recentTransactions', fallback.sections.recentTransactions),
      comingUp: fieldOf(z.boolean(), storedSections, 'comingUp', fallback.sections.comingUp),
    },
  };
}

function readCategories(stored: StoredFields): CategoriesOptions {
  const fallback = defaultViewOptions('categories');
  return {
    panelOpen: fieldOf(z.boolean(), stored, 'panelOpen', fallback.panelOpen),
    groupSmallShares: fieldOf(z.boolean(), stored, 'groupSmallShares', fallback.groupSmallShares),
    includePending: fieldOf(z.boolean(), stored, 'includePending', fallback.includePending),
  };
}

function readForecast(stored: StoredFields): ForecastOptions {
  const fallback = defaultViewOptions('forecast');
  return {
    panelOpen: fieldOf(z.boolean(), stored, 'panelOpen', fallback.panelOpen),
    horizon: fieldOf(horizon, stored, 'horizon', fallback.horizon),
  };
}

const readers: { [P in ViewPage]: (stored: StoredFields, readable: ReadonlySet<string>) => ViewOptions<P> } = {
  dashboard: readDashboard,
  categories: readCategories,
  forecast: readForecast,
};

export function readViewOptions<P extends ViewPage>(page: P, stored: unknown, readable: ReadonlySet<string>): ViewOptions<P> {
  return readers[page](fieldsOf(stored), readable);
}
