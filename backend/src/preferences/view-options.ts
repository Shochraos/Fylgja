import { z } from 'zod';
import { forecastMonths } from '../forecast/forecast-types';
import { layoutSchema, readLayout } from './card-layout';
import type { ViewPage } from './view-pages';

const maxTrendAccounts = 20;

const trendAccounts = z
  .array(z.guid())
  .min(1)
  .transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))])
  .pipe(z.array(z.guid()).min(1).max(maxTrendAccounts))
  .nullable();

const history = z.enum(['6m', '12m', '24m', 'all']);

const dashboardSchema = z.strictObject({
  panelOpen: z.boolean(),
  trendAccounts,
  showProjection: z.boolean(),
  showPreviousMonth: z.boolean(),
  shadeWeekends: z.boolean(),
  countInvestments: z.boolean(),
  subtractCreditCards: z.boolean(),
  history,
  layout: layoutSchema('dashboard'),
});

const categoriesSchema = z.strictObject({
  panelOpen: z.boolean(),
  groupSmallShares: z.boolean(),
  includePending: z.boolean(),
  layout: layoutSchema('categories'),
});

const horizon = z.number().int().min(forecastMonths.min).max(forecastMonths.max);

const calendarEntries = z.enum(['recurring', 'all']);

const forecastSchema = z.strictObject({ panelOpen: z.boolean(), horizon, calendarEntries, layout: layoutSchema('forecast') });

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
    showPreviousMonth: false,
    shadeWeekends: true,
    countInvestments: true,
    subtractCreditCards: true,
    history: '12m',
    layout: null,
  }),
  categories: () => ({ panelOpen: true, groupSmallShares: true, includePending: false, layout: null }),
  forecast: () => ({ panelOpen: true, horizon: forecastMonths.fallback, calendarEntries: 'recurring', layout: null }),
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

function readDashboard(stored: StoredFields, readable: ReadonlySet<string>, owned: ReadonlySet<string>): DashboardOptions {
  const fallback = defaultViewOptions('dashboard');
  return {
    panelOpen: fieldOf(z.boolean(), stored, 'panelOpen', fallback.panelOpen),
    trendAccounts: readableOnly(fieldOf(trendAccounts, stored, 'trendAccounts', fallback.trendAccounts), readable),
    showProjection: fieldOf(z.boolean(), stored, 'showProjection', fallback.showProjection),
    // Fylgja 1.0 stored the comparison as `compareLastMonth`, on by default, and the reader ignores that field, so
    // everyone starts with the comparison off.
    showPreviousMonth: fieldOf(z.boolean(), stored, 'showPreviousMonth', fallback.showPreviousMonth),
    shadeWeekends: fieldOf(z.boolean(), stored, 'shadeWeekends', fallback.shadeWeekends),
    countInvestments: fieldOf(z.boolean(), stored, 'countInvestments', fallback.countInvestments),
    subtractCreditCards: fieldOf(z.boolean(), stored, 'subtractCreditCards', fallback.subtractCreditCards),
    history: fieldOf(history, stored, 'history', fallback.history),
    layout: readLayout('dashboard', stored, owned),
  };
}

function readCategories(stored: StoredFields, _readable: ReadonlySet<string>, owned: ReadonlySet<string>): CategoriesOptions {
  const fallback = defaultViewOptions('categories');
  return {
    panelOpen: fieldOf(z.boolean(), stored, 'panelOpen', fallback.panelOpen),
    groupSmallShares: fieldOf(z.boolean(), stored, 'groupSmallShares', fallback.groupSmallShares),
    includePending: fieldOf(z.boolean(), stored, 'includePending', fallback.includePending),
    layout: readLayout('categories', stored, owned),
  };
}

function readForecast(stored: StoredFields, _readable: ReadonlySet<string>, owned: ReadonlySet<string>): ForecastOptions {
  const fallback = defaultViewOptions('forecast');
  return {
    panelOpen: fieldOf(z.boolean(), stored, 'panelOpen', fallback.panelOpen),
    horizon: fieldOf(horizon, stored, 'horizon', fallback.horizon),
    calendarEntries: fieldOf(calendarEntries, stored, 'calendarEntries', fallback.calendarEntries),
    layout: readLayout('forecast', stored, owned),
  };
}

type Reader<P extends ViewPage> = (stored: StoredFields, readable: ReadonlySet<string>, owned: ReadonlySet<string>) => ViewOptions<P>;

const readers: { [P in ViewPage]: Reader<P> } = {
  dashboard: readDashboard,
  categories: readCategories,
  forecast: readForecast,
};

/**
 * The options of `page` from what is stored: each field that is missing or no longer parses at its default, trend
 * accounts limited to `readable`, Account cards to `owned`.
 */
export function readViewOptions<P extends ViewPage>(
  page: P,
  stored: unknown,
  readable: ReadonlySet<string>,
  owned: ReadonlySet<string>,
): ViewOptions<P> {
  return readers[page](fieldsOf(stored), readable, owned);
}
