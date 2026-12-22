import { type CategoryApi, categoryApi, type MockApi, type SortedBookings } from './mock-api';

// The category routes with the three routes of automatic categories over the
// same bookings. A run that the page asks for stays open until the test ends it.

/** What `GET /api/categories/sorting` answers besides the state of the runs. */
interface SortingFigures {
  /** The sorted payees, counted up to `neededPayees`. */
  readonly payees: number;
  readonly neededPayees: number;
  readonly model: 'notEnough' | 'learning' | 'suggests' | 'sets' | 'unavailable' | null;
}

export interface SortingApiOptions {
  /** The day the entries are listed as of. */
  readonly today: string;
  /** What earlier runs have set and suggested. */
  readonly sorted?: SortedBookings;
  readonly figures?: Partial<SortingFigures>;
}

export interface SortingApi {
  readonly handlers: MockApi;
  readonly categories: CategoryApi;
  /** Ends the oldest open run with what it sorted, or with `'failed'`. Throws while no run is open: wait for its request first. */
  endRun(result: SortedBookings | 'failed'): void;
}

const sizeOf = (bookings: object | undefined) => Object.keys(bookings ?? {}).length;

export function sortingApi({ today, sorted = {}, figures = {} }: SortingApiOptions): SortingApi {
  const categories = categoryApi({ today });
  categories.sort(sorted);
  let enabled = true;
  // One run at work and at most one behind it.
  let runs = 0;
  let last: { failed: boolean; ranAt: string | null; set: number; suggested: number } = {
    failed: false,
    ranAt: null,
    set: 0,
    suggested: 0,
  };

  const handlers: MockApi = {
    ...categories.handlers,
    'GET /api/categories/sorting': () => ({
      status: 200,
      json: { payees: 20, neededPayees: 20, model: 'suggests', ...figures, enabled, running: runs > 0, ...last },
    }),
    'PATCH /api/categories/sorting': ({ body }) => {
      const next = (body as { enabled?: unknown } | undefined)?.enabled;
      if (typeof next !== 'boolean') return { status: 400, json: { error: 'invalidRequest' } };
      enabled = next;
      if (!enabled) categories.sort({});
      return { status: 204 };
    },
    'POST /api/categories/sorting/run': () => {
      runs = Math.min(runs + 1, 2);
      return { status: 202 };
    },
  };

  return {
    handlers,
    categories,
    endRun: (result) => {
      if (runs === 0) throw new Error('No sorting run is open.');
      runs -= 1;
      if (result === 'failed') {
        last = { ...last, failed: true };
        return;
      }
      categories.sort(result);
      last = { failed: false, ranAt: `${today}T09:00:00.000Z`, set: sizeOf(result.set), suggested: sizeOf(result.suggested) };
    },
  };
}
