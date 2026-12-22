import type { BoundType, CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { isBoundType } from './card-types';

// What a layout still has room for: how many cards a page may hold, and the
// items its bound cards show and may still be added for.

/** An item a bound card shows, with the label that names the card. */
export interface CardItem {
  readonly id: string;
  readonly label: string;
}

/** An item to choose in the item picker. */
export interface ItemChoice extends CardItem {
  /** The line that tells the item apart, such as "ING · Checking · ••3000"; `null` where its label says it all. */
  readonly detail: string | null;
}

/** The items a page offers per bound type; a type without items cannot be added. */
export type ItemChoices = Readonly<Partial<Record<BoundType, readonly ItemChoice[]>>>;

/** The most cards, and the most cards of one bound type, a page may hold; the backend checks the same bounds. */
const maxCards = 24;
const maxBoundCards = 10;

/** Whether `layout` has no room for another card of any type. */
export function pageFull(layout: CardLayout): boolean {
  return layout.cards.length >= maxCards;
}

/** The label of the item `card` shows; `undefined` for a card without one or on an item not among `choices`. */
export function itemLabel(choices: ItemChoices, card: LayoutCard): string | undefined {
  const { type } = card;
  return isBoundType(type) ? choices[type]?.find(({ id }) => id === card[type])?.label : undefined;
}

/** Whether a card of `layout` shows the item `id` of `type`. */
export function hasItem(layout: CardLayout, type: BoundType, id: string): boolean {
  return layout.cards.some((card) => card[type] === id);
}

/** Whether `layout` has room for one more card of `type`. */
export function roomForType(layout: CardLayout, type: BoundType): boolean {
  return layout.cards.filter((card) => card.type === type).length < maxBoundCards;
}

/** The items of `type` that no card of `layout` shows: an item goes on one card at most. */
export function freeItems(choices: ItemChoices, layout: CardLayout, type: BoundType): readonly ItemChoice[] {
  return choices[type]?.filter(({ id }) => !hasItem(layout, type, id)) ?? [];
}

/** The items a new card of `type` may show: the free ones, none once the page holds as many cards of the type as it may. */
export function addableItems(choices: ItemChoices, layout: CardLayout, type: BoundType): readonly ItemChoice[] {
  return roomForType(layout, type) ? freeItems(choices, layout, type) : [];
}
