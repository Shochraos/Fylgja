import type { CardLayout } from '../../../../backend/src/preferences/card-layout';
import type { ViewPage } from '../view-options';
import { addableItems, type ItemChoices } from './card-items';
import { isBoundType, pageCardTypes } from './card-types';

// Which cards of a page can still be added to a layout. The toolbar shows Add
// card by it and the dialog lists by it, so the two cannot disagree.

/** What decides which cards a user may add to a page. */
export interface CatalogueContext {
  readonly page: ViewPage;
  /** Whether the user owns a bank account: the cards that list its bookings need one. */
  readonly ownsBankAccount: boolean;
  /** The items the page offers per bound type. */
  readonly items: ItemChoices;
}

export interface CatalogueEntry {
  readonly type: string;
  readonly name: string;
  /** Shown once on a page and already on this one, so it cannot be added. */
  readonly onPage: boolean;
}

/**
 * The page's card types the user can show. A type bound to an item is listed only while an item has no card yet and the
 * page holds fewer cards of the type than it may.
 */
export function cardCatalogue({ page, ownsBankAccount, items }: CatalogueContext, layout: CardLayout): CatalogueEntry[] {
  return Object.entries(pageCardTypes[page])
    .filter(
      ([type, info]) =>
        (ownsBankAccount || !info.needsOwnedAccount) && (!isBoundType(type) || addableItems(items, layout, type).length > 0),
    )
    .map(([type, { name }]) => ({ type, name, onPage: !isBoundType(type) && layout.cards.some((card) => card.type === type) }));
}

/** Whether a card is left to add, also on a full page, where another card has to go first. */
export function hasCardToAdd(context: CatalogueContext, layout: CardLayout): boolean {
  return cardCatalogue(context, layout).some(({ onPage }) => !onPage);
}
