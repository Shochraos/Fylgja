import type { BoundType, CardLayout, LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { isBoundType } from './card-types';

// The items the bound cards of a page show: what the page offers per bound
// type, and which of them a layout still has room for.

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

/** The most cards of one bound type a page may hold; the backend checks the same bound. */
const maxBoundCards = 10;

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
