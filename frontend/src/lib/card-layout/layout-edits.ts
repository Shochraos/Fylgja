import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import type { ViewPage } from '../view-options';
import { accountCardType, cardName, cardTypeInfo, gridColumns, pageCardType, stepName } from './card-types';
import { compactSlots } from './slots';

// The edits of edit mode's card menu and keyboard on a draft layout. Each one
// answers the new layout and the polite live-region sentence that names it, or
// the unchanged layout and `null` when the edit cannot apply (the menu
// disables that entry). Wide-grid edits work on row slots with every card one
// row high; a moved card passes the next card in its columns, because
// vertical compaction would pull it back into any gap it left. The layout
// functions take the backend's generic layout (a card's type is a string), to
// which every page's own layout is assignable.

export type Direction = 'up' | 'down' | 'left' | 'right';

export interface LayoutEdit {
  readonly layout: CardLayout;
  /** What the live region says; `null` when nothing changed. */
  readonly announcement: string | null;
}

/** A card's name for announcements; the caller knows the labels of Account cards' accounts. */
export type NameOf = (card: LayoutCard) => string;

const defaultName: NameOf = (card) => cardName(card);

/** The most cards a page and the most Account cards a page may hold; the backend checks the same bounds. */
const maxCards = 24;
const maxAccountCards = 10;

/** Whether `layout` has room for one more Account card. */
export function roomForAccountCard(layout: CardLayout): boolean {
  return layout.cards.filter((card) => card.type === accountCardType).length < maxAccountCards;
}

function unchanged(layout: CardLayout): LayoutEdit {
  return { layout, announcement: null };
}

function columnsMeet(a: LayoutCard, b: LayoutCard): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w;
}

/** `card` placed in the slot of the nearest card in its columns above or below it, ahead of or behind that card. */
function passNeighbour(cards: readonly LayoutCard[], card: LayoutCard, up: boolean): LayoutCard[] | null {
  const inColumns = cards.filter((other) => other.id !== card.id && columnsMeet(card, other));
  const passed = up ? inColumns.filter((other) => other.y < card.y) : inColumns.filter((other) => other.y > card.y);
  if (passed.length === 0) return null;
  const slot = up ? Math.max(...passed.map((other) => other.y)) : Math.min(...passed.map((other) => other.y)) + 1;
  return cards.map((other) => {
    if (other.id === card.id) return { ...other, y: slot };
    return other.y >= slot ? { ...other, y: other.y + 1 } : other;
  });
}

function sideways(cards: readonly LayoutCard[], card: LayoutCard, delta: number): LayoutCard[] | null {
  const x = card.x + delta;
  if (x < 0 || x + card.w > gridColumns) return null;
  return compactSlots(
    cards.map((other) => (other.id === card.id ? { ...other, x } : other)),
    card.id,
  );
}

/** Moves card `id` one column left or right, or past the next card above or below it in its columns. */
export function moveCard(layout: CardLayout, id: string, direction: Direction, nameOf: NameOf = defaultName): LayoutEdit {
  const card = layout.cards.find((item) => item.id === id);
  if (card === undefined) return unchanged(layout);
  const vertical = direction === 'up' || direction === 'down';
  const moved = vertical
    ? passNeighbour(layout.cards, card, direction === 'up')
    : sideways(layout.cards, card, direction === 'left' ? -1 : 1);
  if (moved === null) return unchanged(layout);
  const cards = vertical ? compactSlots(moved) : moved;
  const placed = cards.find((item) => item.id === id) ?? card;
  return {
    layout: { cards, narrow: layout.narrow },
    announcement: `${nameOf(card)} moved to row ${placed.y + 1}, column ${placed.x + 1}.`,
  };
}

/** Makes card `id` `delta` columns wider or narrower within its type's limits; cards it now overlaps move down. */
export function resizeCard(layout: CardLayout, id: string, delta: number, nameOf: NameOf = defaultName): LayoutEdit {
  const card = layout.cards.find((item) => item.id === id);
  if (card === undefined) return unchanged(layout);
  const widths = cardTypeInfo(card.type)?.widths ?? { min: 1, max: gridColumns };
  const w = Math.min(Math.max(card.w + delta, widths.min), widths.max);
  if (w === card.w) return unchanged(layout);
  const x = Math.min(card.x, gridColumns - w);
  const cards = compactSlots(
    layout.cards.map((other) => (other.id === id ? { ...other, x, w } : other)),
    id,
  );
  return { layout: { cards, narrow: layout.narrow }, announcement: `${nameOf(card)} is ${w} of ${gridColumns} columns wide.` };
}

/** Moves card `id` `delta` size steps within its type's steps. */
export function stepCard(layout: CardLayout, id: string, delta: number, nameOf: NameOf = defaultName): LayoutEdit {
  const card = layout.cards.find((item) => item.id === id);
  if (card === undefined) return unchanged(layout);
  const steps = cardTypeInfo(card.type)?.steps ?? 3;
  const step = Math.min(Math.max(card.step + delta, 0), steps - 1);
  if (step === card.step) return unchanged(layout);
  const cards = layout.cards.map((other) => (other.id === id ? { ...other, step } : other));
  return { layout: { cards, narrow: layout.narrow }, announcement: `${nameOf(card)} set to size ${stepName(card.type, step)}.` };
}

/** Takes card `id` off the page: out of the wide grid and the one-column order alike. */
export function hideCard(layout: CardLayout, id: string, nameOf: NameOf = defaultName): LayoutEdit {
  const card = layout.cards.find((item) => item.id === id);
  if (card === undefined) return unchanged(layout);
  return {
    layout: {
      cards: compactSlots(layout.cards.filter((item) => item.id !== id)),
      narrow: layout.narrow.filter((item) => item !== id),
    },
    announcement: `${nameOf(card)} hidden.`,
  };
}

/** The account an added Account card shows, with the label that names the card. */
export interface CardAccount {
  readonly id: string;
  readonly label: string;
}

function freeId(type: string, taken: ReadonlySet<string>): string {
  const base = type.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  if (type !== accountCardType && !taken.has(base)) return base;
  let number = type === accountCardType ? 1 : 2;
  while (taken.has(`${base}-${number}`)) number += 1;
  return `${base}-${number}`;
}

function addable(page: ViewPage, layout: CardLayout, type: string, account: CardAccount | undefined): boolean {
  const info = pageCardType(page, type);
  if (info === undefined || layout.cards.length >= maxCards) return false;
  if (info.single) return account === undefined && !layout.cards.some((card) => card.type === type);
  return account !== undefined && roomForAccountCard(layout) && !layout.cards.some((card) => card.account === account.id);
}

/** Puts a card of `type` at the top of the wide grid and of the one-column order, at its type's default width and step. */
export function addCard(page: ViewPage, layout: CardLayout, type: string, account?: CardAccount): LayoutEdit {
  const info = pageCardType(page, type);
  if (info === undefined || !addable(page, layout, type, account)) return unchanged(layout);
  const id = freeId(type, new Set(layout.cards.map((card) => card.id)));
  const added: LayoutCard = { id, type, x: 0, y: 0, w: info.widths.default, step: info.defaultStep };
  if (account !== undefined) added.account = account.id;
  const cards = compactSlots([added, ...layout.cards.map((card) => ({ ...card, y: card.y + 1 }))]);
  return { layout: { cards, narrow: [id, ...layout.narrow] }, announcement: `${cardName(added, account?.label)} added.` };
}

/** Points Account card `id` at `account`, which no other Account card of the page shows; its place stays. */
export function changeAccount(layout: CardLayout, id: string, account: CardAccount, nameOf: NameOf = defaultName): LayoutEdit {
  const card = layout.cards.find((item) => item.id === id);
  if (card === undefined || card.type !== accountCardType || layout.cards.some((item) => item.account === account.id)) {
    return unchanged(layout);
  }
  const cards = layout.cards.map((item) => (item.id === id ? { ...item, account: account.id } : item));
  return { layout: { cards, narrow: layout.narrow }, announcement: `${nameOf(card)} changed to ${account.label}.` };
}

/** Moves card `id` one place up or down the one-column order; the wide grid stays as it is. */
export function moveNarrow(layout: CardLayout, id: string, direction: 'up' | 'down', nameOf: NameOf = defaultName): LayoutEdit {
  const card = layout.cards.find((item) => item.id === id);
  const from = layout.narrow.indexOf(id);
  const to = direction === 'up' ? from - 1 : from + 1;
  if (card === undefined || from < 0 || to < 0 || to >= layout.narrow.length) return unchanged(layout);
  const narrow = [...layout.narrow];
  narrow.splice(from, 1);
  narrow.splice(to, 0, id);
  return { layout: { cards: layout.cards, narrow }, announcement: `${nameOf(card)} moved to position ${to + 1} of ${narrow.length}.` };
}
