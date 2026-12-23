import { expect, test } from '@playwright/test';
import type { CardLayout, LayoutCard } from '../../backend/src/preferences/card-layout';
import { cardName, maxRows, pageCardType } from '../src/lib/card-layout/card-types';
import { clampLayout } from '../src/lib/card-layout/clamp';
import {
  addCard,
  changeItem,
  deleteCard,
  moveCard,
  moveNarrow,
  resizeCard,
  setHeight,
  withHeights,
} from '../src/lib/card-layout/layout-edits';
import { toGridItems, toSlots } from '../src/lib/card-layout/slots';
import { fixtureDefaultLayouts } from './support/mock-api';

// The card layout model without a browser: per-type limits clamped on read, the
// row slots a layout stores against the positions the grid renders, and the
// edits that edit mode's menu and keyboard make, with their live-region texts.

const dashboard: CardLayout = fixtureDefaultLayouts.dashboard;

function card(layout: CardLayout, id: string): LayoutCard {
  const found = layout.cards.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no card ${id}`);
  return found;
}

/** Whether every card fits the 10 columns and no two cards in one slot share a column, as the backend checks. */
function valid({ cards }: CardLayout): boolean {
  return (
    cards.every((item) => item.x >= 0 && item.x + item.w <= 10) &&
    cards.every((a, index) => cards.slice(index + 1).every((b) => a.y !== b.y || a.x + a.w <= b.x || b.x + b.w <= a.x))
  );
}

const dashboardHeights = new Map([
  ['cash-balance', 300],
  ['net-worth', 200],
  ['banks', 600],
  ['coming-up', 150],
  ['recent-transactions', 400],
]);

test.describe('clamping on read', () => {
  test('takes the nearest allowed width and step and leaves allowed values alone', () => {
    const stored: CardLayout = {
      cards: [
        { id: 'cash-balance', type: 'cashBalance', x: 0, y: 0, w: 10, step: 2 },
        { id: 'net-worth', type: 'netWorth', x: 0, y: 1, w: 2, step: 1 },
        { id: 'banks', type: 'banks', x: 4, y: 1, w: 6, step: 2 },
        { id: 'coming-up', type: 'comingUp', x: 0, y: 2, w: 5, step: 0 },
      ],
      narrow: ['cash-balance', 'net-worth', 'banks', 'coming-up'],
    };
    const clamped = clampLayout('dashboard', stored);
    expect(card(clamped, 'net-worth')).toMatchObject({ x: 0, y: 1, w: 4, step: 1 });
    expect(card(clamped, 'banks')).toMatchObject({ x: 4, y: 1, w: 6, step: 1 });
    expect(card(clamped, 'cash-balance')).toEqual(stored.cards[0]);
    expect(card(clamped, 'coming-up')).toEqual(stored.cards[3]);
    expect(clamped.narrow).toEqual(stored.narrow);
  });

  test('takes the nearest allowed height, and leaves a card without one as 1.1 saved it', () => {
    const smallest = pageCardType('dashboard', 'banks')?.rows.min ?? 0;
    const stored: CardLayout = {
      cards: [
        { id: 'banks', type: 'banks', x: 0, y: 0, w: 6, step: 1, h: 1 },
        { id: 'net-worth', type: 'netWorth', x: 6, y: 0, w: 4, step: 1, h: 20 },
        { id: 'cash-balance', type: 'cashBalance', x: 0, y: 1, w: 10, step: 2 },
      ],
      narrow: ['banks', 'net-worth', 'cash-balance'],
    };
    const clamped = clampLayout('dashboard', stored);
    expect(smallest).toBeGreaterThan(1);
    expect(clamped.cards).toEqual([{ ...stored.cards[0], h: smallest }, stored.cards[1], stored.cards[2]]);
  });

  test('a width clamped into a neighbour saves back without overlap', () => {
    const stored: CardLayout = {
      cards: [
        { id: 'net-worth', type: 'netWorth', x: 0, y: 0, w: 2, step: 1 },
        { id: 'banks', type: 'banks', x: 2, y: 0, w: 8, step: 1 },
        { id: 'cash-balance', type: 'cashBalance', x: 7, y: 1, w: 3, step: 1 },
      ],
      narrow: ['net-worth', 'banks', 'cash-balance'],
    };
    const clamped = clampLayout('dashboard', stored);
    expect(card(clamped, 'net-worth').w).toBe(4);
    expect(card(clamped, 'cash-balance')).toMatchObject({ x: 5, w: 5 });
    expect(valid(clamped)).toBe(true);
  });
});

test.describe('row slots and rendered positions', () => {
  test('the default layouts survive the round trip through the grid', () => {
    for (const layout of Object.values(fixtureDefaultLayouts)) {
      const heights = new Map(layout.cards.map((item, index) => [item.id, 120 + 90 * index]));
      expect(toSlots(toGridItems(layout.cards, heights), layout.cards)).toEqual(layout.cards);
    }
    const items = toGridItems(dashboard.cards, dashboardHeights);
    expect(toSlots(items, dashboard.cards)).toEqual(dashboard.cards);
    const item = (id: string) => items.find((entry) => entry.i === id);
    const netWorth = item('net-worth');
    expect(item('coming-up')?.y).toBe((netWorth?.y ?? 0) + (netWorth?.h ?? 0));
  });

  test('a short card beside a tall one survives the round trip', () => {
    const cards: LayoutCard[] = [
      { id: 'banks', type: 'banks', x: 0, y: 0, w: 4, step: 1 },
      { id: 'net-worth', type: 'netWorth', x: 4, y: 0, w: 6, step: 1 },
      { id: 'coming-up', type: 'comingUp', x: 4, y: 1, w: 6, step: 1 },
      { id: 'recent-transactions', type: 'recentTransactions', x: 0, y: 2, w: 10, step: 0 },
    ];
    const heights = new Map([
      ['banks', 700],
      ['net-worth', 100],
      ['coming-up', 120],
      ['recent-transactions', 300],
    ]);
    expect(toSlots(toGridItems(cards, heights), cards)).toEqual(cards);
  });

  test('slots come from the rendered positions, not the stored ones', () => {
    // Coming up grew while editing and the user dragged Recent transactions, made narrower, beside Banks and accounts.
    const rendered = [
      { i: 'cash-balance', x: 0, y: 0, w: 10, h: 300 },
      { i: 'recent-transactions', x: 0, y: 300, w: 4, h: 400 },
      { i: 'banks', x: 4, y: 300, w: 6, h: 600 },
      { i: 'net-worth', x: 0, y: 700, w: 4, h: 200 },
      { i: 'coming-up', x: 0, y: 900, w: 4, h: 900 },
    ];
    const slots = toSlots(rendered, dashboard.cards);
    expect(slots.map((item) => [item.id, item.x, item.y, item.w])).toEqual([
      ['cash-balance', 0, 0, 10],
      ['recent-transactions', 0, 1, 4],
      ['banks', 4, 1, 6],
      ['net-worth', 0, 2, 4],
      ['coming-up', 0, 3, 4],
    ]);
    expect(valid({ cards: slots, narrow: dashboard.narrow })).toBe(true);
  });
});

test.describe('edits on the wide grid', () => {
  test('moving right stays inside the grid and announces the new row and column', () => {
    const { layout, announcement } = moveCard(dashboard, 'net-worth', 'right');
    expect(announcement).toBe('Net worth moved to row 2, column 2.');
    expect(card(layout, 'net-worth')).toMatchObject({ x: 1, y: 1 });
    expect(valid(layout)).toBe(true);
    expect(layout.narrow).toEqual(dashboard.narrow);
    expect(moveCard(dashboard, 'banks', 'right')).toEqual({ layout: dashboard, announcement: null });
    expect(moveCard(dashboard, 'cash-balance', 'up')).toEqual({ layout: dashboard, announcement: null });
  });

  test('moving up or down passes the next card in the same columns', () => {
    const down = moveCard(dashboard, 'net-worth', 'down');
    expect(down.announcement).toBe('Net worth moved to row 3, column 1.');
    expect(card(down.layout, 'coming-up').y).toBe(1);
    const below = moveCard(dashboard, 'banks', 'down');
    expect(below.announcement).toBe('Banks and accounts moved to row 5, column 5.');
    expect(card(below.layout, 'recent-transactions').y).toBe(3);
    const up = moveCard(dashboard, 'recent-transactions', 'up');
    expect(up.announcement).toBe('Recent transactions moved to row 3, column 1.');
    expect(card(up.layout, 'coming-up').y).toBe(3);
    for (const result of [down, below, up]) expect(valid(result.layout)).toBe(true);
    expect(moveCard(dashboard, 'recent-transactions', 'down').announcement).toBeNull();
  });

  test('width stops at the type limits and makes room', () => {
    expect(resizeCard(dashboard, 'net-worth', -1)).toEqual({ layout: dashboard, announcement: null });
    const wider = resizeCard(dashboard, 'net-worth', 1);
    expect(wider.announcement).toBe('Net worth is 5 of 10 columns wide.');
    expect(valid(wider.layout)).toBe(true);
    let layout = dashboard;
    for (let i = 0; i < 8; i++) layout = resizeCard(layout, 'banks', 1).layout;
    expect(card(layout, 'banks')).toMatchObject({ x: 0, w: 10 });
    expect(valid(layout)).toBe(true);
    expect(resizeCard(layout, 'banks', 1).announcement).toBeNull();
  });

  test('a height stops at the smallest of its type and at the largest a layout may hold, and moves no card in its slot', () => {
    const smallest = pageCardType('dashboard', 'netWorth')?.rows.min ?? 0;
    const taller = setHeight(dashboard, 'net-worth', 25);
    expect(taller.announcement).toBe('Net worth is 25 rows high.');
    expect(taller.layout.cards).toEqual(dashboard.cards.map((item) => (item.id === 'net-worth' ? { ...item, h: 25 } : item)));
    expect(setHeight(taller.layout, 'net-worth', 25)).toEqual({ layout: taller.layout, announcement: null });
    expect(card(setHeight(taller.layout, 'net-worth', 1).layout, 'net-worth').h).toBe(smallest);
    expect(card(setHeight(taller.layout, 'net-worth', 9999).layout, 'net-worth').h).toBe(maxRows);
  });

  test('a new width and a move leave every height alone', () => {
    const rows = new Map(dashboard.cards.map(({ id }, index) => [id, 20 + index]));
    const heights = ({ cards }: CardLayout) => new Map(cards.map(({ id, h }) => [id, h]));
    const layout = withHeights(dashboard, rows);
    expect(heights(layout)).toEqual(rows);
    for (const { layout: edited } of [
      resizeCard(layout, 'net-worth', 3),
      resizeCard(layout, 'cash-balance', -4),
      moveCard(layout, 'net-worth', 'down'),
      moveCard(layout, 'net-worth', 'right'),
    ]) {
      expect(edited).not.toEqual(layout);
      expect(heights(edited)).toEqual(rows);
    }
    // Heights a card already has stay, whatever was measured.
    expect(withHeights(layout, new Map([['net-worth', 90]]))).toEqual(layout);
  });
});

test.describe('deleting and adding', () => {
  test('deleting removes a card from both lists', () => {
    const { layout, announcement } = deleteCard(dashboard, 'banks');
    expect(announcement).toBe('Banks and accounts card deleted.');
    expect(layout.cards.map((item) => item.id)).not.toContain('banks');
    expect(layout.narrow).toEqual(['cash-balance', 'net-worth', 'coming-up', 'recent-transactions']);
    expect(valid(layout)).toBe(true);
  });

  test('a new card goes to the top of both lists at its default size', () => {
    const without = deleteCard(dashboard, 'coming-up').layout;
    const added = addCard('dashboard', without, 'comingUp');
    expect(added.announcement).toBe('Coming up added.');
    expect(added.layout.cards[0]).toEqual({
      id: 'coming-up',
      type: 'comingUp',
      x: 0,
      y: 0,
      w: 4,
      step: 1,
      h: pageCardType('dashboard', 'comingUp')?.rows.default,
    });
    for (const item of without.cards) expect(card(added.layout, item.id).y).toBe(item.y + 1);
    expect(added.layout.narrow).toEqual(['coming-up', ...without.narrow]);
    expect(addCard('dashboard', dashboard, 'banks')).toEqual({ layout: dashboard, announcement: null });

    const account = { id: '5f0c6c1e-8d1f-4c55-9d43-2f1b7e0a9c11', label: 'Joint account' };
    const withAccount = addCard('dashboard', dashboard, 'account', account);
    expect(withAccount.announcement).toBe('Joint account added.');
    expect(withAccount.layout.cards[0]).toMatchObject({ type: 'account', x: 0, y: 0, w: 5, step: 1, account: account.id });
    expect(withAccount.layout.narrow[0]).toBe(withAccount.layout.cards[0]?.id);
    expect(valid(withAccount.layout)).toBe(true);
    expect(addCard('dashboard', withAccount.layout, 'account', account).announcement).toBeNull();
    expect(cardName({ type: 'account' }, 'Joint account')).toBe('Joint account');
  });

  test('a page holds up to ten cards of a bound type, each on another item', () => {
    const items = Array.from({ length: 11 }, (_, index) => ({
      id: `5f0c6c1e-8d1f-4c55-9d43-2f1b7e0a9c${index + 10}`,
      label: `Item ${index + 1}`,
    }));
    const [first, second, third] = items;
    if (first === undefined || second === undefined || third === undefined) throw new Error('There are eleven items.');
    for (const type of ['account', 'depot', 'category'] as const) {
      const empty: CardLayout = { cards: [], narrow: [] };
      expect(addCard('dashboard', empty, type).announcement).toBeNull();
      const two = addCard('dashboard', addCard('dashboard', empty, type, first).layout, type, second).layout;
      expect(two.cards.map((item) => [item.id, item[type]])).toEqual([
        [`${type}-2`, second.id],
        [`${type}-1`, first.id],
      ]);

      const changed = changeItem(two, `${type}-1`, third, () => first.label);
      expect(changed.announcement).toBe('Item 1 changed to Item 3.');
      expect(card(changed.layout, `${type}-1`)).toEqual({ ...card(two, `${type}-1`), [type]: third.id });
      expect(changeItem(two, `${type}-1`, second)).toEqual({ layout: two, announcement: null });

      const full = items.slice(0, 10).reduce((layout, item) => addCard('dashboard', layout, type, item).layout, empty);
      expect(full.cards).toHaveLength(10);
      expect(addCard('dashboard', full, type, items[10])).toEqual({ layout: full, announcement: null });
    }
    expect(changeItem(dashboard, 'net-worth', first)).toEqual({ layout: dashboard, announcement: null });
  });
});

test.describe('edits in one column', () => {
  test('moving reorders the narrow list only', () => {
    const { layout, announcement } = moveNarrow(dashboard, 'net-worth', 'up');
    expect(announcement).toBe('Net worth moved to position 1 of 5.');
    expect(layout.narrow).toEqual(['net-worth', 'cash-balance', 'banks', 'coming-up', 'recent-transactions']);
    expect(layout.cards).toEqual(dashboard.cards);
    expect(moveNarrow(dashboard, 'cash-balance', 'up')).toEqual({ layout: dashboard, announcement: null });
    expect(moveNarrow(dashboard, 'recent-transactions', 'down')).toEqual({ layout: dashboard, announcement: null });
  });
});
