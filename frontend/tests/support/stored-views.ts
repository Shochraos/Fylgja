import type { CardLayout, ViewPage } from '../../src/lib/view-options';
import type { ViewOptionsResponse } from './fixtures';
import { defaultMockApi, type MockApi, type MockRequest } from './mock-api';

// The view-option routes with state, for the specs that edit a page's layout,
// and what their saves sent.

export type LayoutCard = CardLayout['cards'][number];

/**
 * The view-option routes with state: a save is what the next read answers, a reset goes back to the defaults, and
 * `initial` is a stored layout per page before any save.
 */
export function storedViews(initial: Partial<Record<ViewPage, CardLayout>> = {}): MockApi {
  const read = defaultMockApi['GET /api/preferences/views/:page'];
  if (read === undefined) throw new Error('The default mock reads no view options.');
  const stored = new Map<string, unknown>();
  const layouts = new Map<string, CardLayout>(Object.entries(initial));
  return {
    'GET /api/preferences/views/:page': async (request) => {
      const reply = await read(request);
      const viewPage = request.params.page ?? '';
      if (reply.status !== 200) return reply;
      const answer = reply.json as ViewOptionsResponse;
      const saved = stored.get(viewPage);
      const layout = layouts.get(viewPage);
      const options = saved ?? (layout === undefined ? answer.options : { ...answer.options, layout });
      return { ...reply, json: { ...answer, options } };
    },
    'PUT /api/preferences/views/:page': ({ params, body }) => {
      stored.set(params.page ?? '', body);
      return { status: 200, json: { options: body } };
    },
    'DELETE /api/preferences/views/:page': ({ params }) => {
      stored.delete(params.page ?? '');
      layouts.delete(params.page ?? '');
      return { status: 204 };
    },
  };
}

/** The view-option writes among `writes`, in order. */
export const viewWrites = (writes: readonly MockRequest[]) => writes.filter(({ path }) => path.startsWith('/api/preferences/views/'));

/** The layout a view-options `PUT` sent. */
export function sentLayout(write: MockRequest | undefined): CardLayout | null {
  if (write === undefined || write.method !== 'PUT') throw new Error('No view-options save was sent.');
  return (write.body as { layout: CardLayout | null }).layout;
}

export function cardOf(layout: CardLayout | null, id: string): LayoutCard {
  const card = layout?.cards.find((item) => item.id === id);
  if (card === undefined) throw new Error(`The layout has no card ${id}.`);
  return card;
}

/** Whether two cards of `layout` share a row slot and a column. */
export function overlapping(layout: CardLayout | null): boolean {
  const cards = layout?.cards ?? [];
  return cards.some((a, index) => cards.slice(index + 1).some((b) => a.y === b.y && a.x < b.x + b.w && b.x < a.x + a.w));
}
