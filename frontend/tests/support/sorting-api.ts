import type { CategorySorting } from '../../src/lib/category-sorting';
import { type CategoryApi, categoryApi, type MockApi, type SortedBookings } from './mock-api';

// The category routes with the three routes of automatic categories over the
// same bookings. A run stays open until the test ends it.

export interface SortingApiOptions {
  /** The day the entries are listed as of. */
  readonly today: string;
  /** What earlier runs have set and suggested. */
  readonly sorted?: SortedBookings;
  /** Changes to what `GET /api/categories/sorting` answers at the start. */
  readonly state?: Partial<CategorySorting>;
}

/** What a run sorted; `counts` stands in for figures larger than the fixtures' bookings. */
export interface RunResult extends SortedBookings {
  readonly counts?: Pick<CategorySorting, 'set' | 'suggested'>;
}

export interface SortingApi {
  readonly handlers: MockApi;
  readonly categories: CategoryApi;
  /** Starts a run as a sync does, without a request of the page. */
  startSyncRun(): void;
  /**
   * Ends the oldest open run with what it sorted, or with `'failed'`. While the switch is off, a sync's run stores nothing and
   * one for older bookings no suggestions. Throws while no run is open: wait for its request first.
   */
  endRun(result: RunResult | 'failed'): void;
  /** Forgets the open runs and that the last one failed, as a server does that starts again. */
  restart(): void;
}

const sizeOf = (bookings: object = {}) => Object.keys(bookings).length;

export function sortingApi({ today, sorted = {}, state: initial = {} }: SortingApiOptions): SortingApi {
  const categories = categoryApi({ today });
  categories.sort(sorted);
  let state: CategorySorting = {
    enabled: true,
    running: false,
    failed: false,
    ranAt: null,
    model: 'suggests',
    payees: 20,
    neededPayees: 20,
    set: 0,
    suggested: 0,
    ...initial,
  };
  const open: ('sync' | 'older')[] = [];
  let storedRuns = 0;

  const handlers: MockApi = {
    ...categories.handlers,
    'GET /api/categories/sorting': () => ({ status: 200, json: { ...state, running: open.length > 0 } satisfies CategorySorting }),
    'PATCH /api/categories/sorting': ({ body }) => {
      const enabled = (body as { enabled?: unknown } | undefined)?.enabled;
      if (typeof enabled !== 'boolean') return { status: 400, json: { error: 'invalidRequest' } };
      state = { ...state, enabled };
      if (!enabled) categories.sort({});
      return { status: 204 };
    },
    'POST /api/categories/sorting/run': () => {
      // One that still waits behind another run serves this request too.
      if (!open.slice(1).includes('older')) open.push('older');
      return { status: 202 };
    },
  };

  return {
    handlers,
    categories,
    startSyncRun: () => void open.push('sync'),
    endRun: (result) => {
      const kind = open.shift();
      if (kind === undefined) throw new Error('No sorting run is open.');
      if (result === 'failed') {
        state = { ...state, failed: true };
        return;
      }
      state = { ...state, failed: false };
      if (kind === 'sync' && !state.enabled) return;
      const { set = {}, suggested = {}, counts = { set: sizeOf(set), suggested: sizeOf(suggested) } } = result;
      categories.sort({ set, suggested: state.enabled ? suggested : {} });
      storedRuns += 1;
      const ranAt = new Date(Date.parse(`${today}T09:00:00.000Z`) + storedRuns * 1_000).toISOString();
      state = { ...state, set: counts.set, suggested: state.enabled ? counts.suggested : 0, ranAt };
    },
    restart: () => {
      open.length = 0;
      state = { ...state, failed: false };
    },
  };
}
