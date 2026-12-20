import type { CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import type { ViewPage } from '../view-options';
import { gridColumns, pageCardType } from './card-types';
import { compactSlots, overlapping } from './slots';

// Stored widths and steps follow the limits of the day they were saved; on
// read each takes the nearest value today's catalogue allows, so a save of the
// read layout passes the backend's checks.

function between(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function clampCard(page: ViewPage, card: LayoutCard): LayoutCard {
  const type = pageCardType(page, card.type);
  if (type === undefined) return card;
  const w = between(card.w, type.widths.min, type.widths.max);
  const x = Math.min(card.x, gridColumns - w);
  const step = between(card.step, 0, type.steps - 1);
  return w === card.w && x === card.x && step === card.step ? card : { ...card, x, w, step };
}

/** `layout` with each card's width and step inside its type's limits; a card widened into a neighbour moves that one down. */
export function clampLayout(page: ViewPage, layout: CardLayout): CardLayout {
  const cards = layout.cards.map((card) => clampCard(page, card));
  if (cards.every((card, index) => card === layout.cards[index])) return layout;
  return { cards: overlapping(cards) ? compactSlots(cards) : cards, narrow: layout.narrow };
}
