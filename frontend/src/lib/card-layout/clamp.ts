import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import type { ViewPage } from '../view-options';
import { type CardTypeInfo, gridColumns, maxRows, pageCardType } from './card-types';
import { compactSlots, overlapping } from './slots';

// Stored widths, heights and steps follow the limits of the day they were
// saved; on read each takes the nearest value today's catalogue allows, so a
// save of the read layout passes the backend's checks.

function between(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** `rows` held to the heights a card of the type may have. */
export function clampRows(type: CardTypeInfo | undefined, rows: number): number {
  return between(rows, type?.rows.min ?? 1, maxRows);
}

function clampCard(page: ViewPage, card: LayoutCard): LayoutCard {
  const type = pageCardType(page, card.type);
  if (type === undefined) return card;
  const w = between(card.w, type.widths.min, type.widths.max);
  const x = Math.min(card.x, gridColumns - w);
  const step = between(card.step, 0, type.steps - 1);
  const h = card.h === undefined ? undefined : clampRows(type, card.h);
  if (w === card.w && x === card.x && step === card.step && h === card.h) return card;
  return { ...card, x, w, step, ...(h === undefined ? {} : { h }) };
}

/** `layout` with each card's width, height and step inside its type's limits; a card widened into a neighbour moves that one down. */
export function clampLayout(page: ViewPage, layout: CardLayout): CardLayout {
  const cards = layout.cards.map((card) => clampCard(page, card));
  if (cards.every((card, index) => card === layout.cards[index])) return layout;
  return { cards: overlapping(cards) ? compactSlots(cards) : cards, narrow: layout.narrow };
}
