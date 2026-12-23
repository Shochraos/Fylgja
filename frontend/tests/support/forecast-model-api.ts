import type { ForecastModel } from '../../src/lib/forecast-model';
import {
  type ForecastAssumptions,
  type ForecastEntry,
  fixtureAssumptions,
  fixtureForecastDays,
  fixtureModelCash,
  fixturePayments,
  type PlannedEventFixture,
  type ReadyForecastResponse,
} from './fixtures';
import { type ForecastApi, forecastApi, type MockApi, type MockReply } from './mock-api';

// The forecast routes with what the model and the user's choices on monthly
// payments change in them: the path under the cash, the list of payments, the
// calendar's days and Coming up. A run stays open until the test ends it.

type Payment = ReadyForecastResponse['recurring'][number];
type StoredPath = ReturnType<typeof fixtureModelCash>;

export interface ForecastModelApiOptions {
  /** The day the forecast is seen on. */
  readonly today: string;
  readonly assumptions?: ForecastAssumptions;
  readonly events?: readonly PlannedEventFixture[];
  /** The path of the last run; `null` before the first one. Default `fixtureModelCash(today)`. */
  readonly path?: StoredPath | null;
  /** What the runs' state answers at the start: by default on, and the last run did not fail. */
  readonly state?: Partial<Omit<ForecastModel, 'running'>>;
  /** The monthly payments at the start; default `fixturePayments`. */
  readonly payments?: readonly Payment[];
  /** The payments that today's rule no longer finds: they are listed only while the user has a choice on them. */
  readonly keptByChoice?: readonly string[];
}

export interface ForecastModelApi {
  readonly handlers: MockApi;
  readonly forecast: ForecastApi;
  /** The monthly payments as the next read lists them, in the API's order. */
  payments(): Payment[];
  /** Starts a run as a sync does, without a request of the page. */
  startSyncRun(): void;
  /** Turns the model off, as an admin does. */
  switchOff(): void;
  /** Ends the oldest open run with the path it made, or with `'failed'`. Throws while no run is open: wait for its request first. */
  endRun(result: StoredPath | 'failed'): void;
}

const invalidRequest: MockReply = { status: 400, json: { error: 'invalidRequest' } };
const notFound: MockReply = { status: 404, json: { error: 'notFound' } };

/** `YYYY-MM` moved by `count` months. */
function monthFrom(month: string, count: number): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + count, 1)).toISOString().slice(0, 7);
}

export function forecastModelApi({
  today,
  assumptions = fixtureAssumptions(today),
  events,
  path: initialPath = fixtureModelCash(today),
  state: { enabled: initiallyEnabled = true, failed: initiallyFailed = false } = {},
  payments: initialPayments = fixturePayments,
  keptByChoice = [],
}: ForecastModelApiOptions): ForecastModelApi {
  const forecast = forecastApi({ today, assumptions, ...(events === undefined ? {} : { events }) });
  const choices = new Map(initialPayments.map(({ id, choice }) => [id, choice]));
  let path = initialPath;
  let enabled = initiallyEnabled;
  let failed = initiallyFailed;
  let open: ('sync' | 'request')[] = [];

  const payments = (): Payment[] =>
    initialPayments
      .map((payment) => ({ ...payment, choice: choices.get(payment.id) ?? null }))
      .filter(({ id, choice }) => choice !== null || !keptByChoice.includes(id));
  const cash = (): ReadyForecastResponse['cash'] => {
    if (!enabled) return { method: 'rules', reason: 'off' };
    if (forecast.assumptions().spendingBasis !== 'automatic') return { method: 'rules', reason: 'basisChosen' };
    return path ?? { method: 'rules', reason: 'none' };
  };
  /** What the forecast schedules in `month` after today. */
  const scheduledIn = (month: string): ForecastEntry[] =>
    payments()
      .filter((payment) => payment.cash && payment.choice !== 'dismissed')
      .map(({ id, accountId, kind, name, amountMinor, dayOfMonth }) => ({
        day: `${month}-${String(dayOfMonth).padStart(2, '0')}`,
        kind,
        name,
        amountMinor,
        accountId,
        sourceId: id,
      }))
      .filter(({ day }) => day > today)
      .sort((a, b) => a.day.localeCompare(b.day));

  const handlers: MockApi = {
    ...forecast.handlers,
    'GET /api/forecast': async (request) => {
      const reply = await forecast.handlers['GET /api/forecast']?.(request);
      if (reply?.status !== 200) return reply ?? invalidRequest;
      return { status: 200, json: { ...(reply.json as ReadyForecastResponse), cash: cash(), recurring: payments() } };
    },
    'GET /api/forecast/days': ({ query }) => {
      const month = query.month ?? today.slice(0, 7);
      const answer = fixtureForecastDays(month, today, cash());
      if (answer.status !== 'ready') return invalidRequest;
      const scheduled = scheduledIn(month);
      const days = answer.days.map((day) => (day.booked ? day : { ...day, entries: scheduled.filter((entry) => entry.day === day.day) }));
      return { status: 200, json: { ...answer, days } };
    },
    'GET /api/forecast/upcoming': ({ query }) => {
      const entries = [0, 1, 2, 3, 4, 5, 6].flatMap((count) => scheduledIn(monthFrom(today.slice(0, 7), count)));
      const nextIncome = entries.find(({ kind }) => kind === 'income') ?? null;
      return { status: 200, json: { status: 'ready', currency: 'EUR', entries: entries.slice(0, Number(query.limit ?? '5')), nextIncome } };
    },
    'GET /api/forecast/model': () => ({ status: 200, json: { enabled, running: open.length > 0, failed } satisfies ForecastModel }),
    'POST /api/forecast/model/run': () => {
      // One that still waits behind another run serves this request too.
      if (enabled && !open.slice(1).includes('request')) open.push('request');
      return { status: 202 };
    },
    'PUT /api/forecast/recurring/:id': ({ params, body }) => {
      const { choice, ...unknownFields } = (body ?? {}) as { choice?: unknown };
      if ((choice !== 'confirmed' && choice !== 'dismissed') || Object.keys(unknownFields).length > 0) return invalidRequest;
      const payment = payments().find(({ id }) => id === params.id);
      if (payment === undefined) return notFound;
      choices.set(payment.id, choice);
      return { status: 204 };
    },
    'DELETE /api/forecast/recurring/:id': ({ params }) => {
      if (params.id === undefined || (choices.get(params.id) ?? null) === null) return notFound;
      choices.set(params.id, null);
      return { status: 204 };
    },
  };

  return {
    handlers,
    forecast,
    payments,
    startSyncRun: () => void open.push('sync'),
    switchOff: () => {
      enabled = false;
    },
    endRun: (result) => {
      if (open.length === 0) throw new Error('No forecast run is open.');
      open = open.slice(1);
      failed = result === 'failed';
      if (result !== 'failed') path = result;
    },
  };
}
