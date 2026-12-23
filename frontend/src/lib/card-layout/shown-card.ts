import type { LayoutCard } from '../../../../backend/src/preferences/card-layout';
import { cardTypeInfo } from './card-types';

// What of a stored card counts where the grid shows it. A height counts on the
// wide grid only: there the card shows what its type loads for a set height, and
// scrolls when that is more than fits. On one column, and without a height, a
// card follows its content at its own size step.

/** `card` as it shows: with `h` exactly when that height counts, and at the size step it shows. */
export function shownCard(card: LayoutCard, wide: boolean): LayoutCard {
  const { h, ...content } = card;
  if (!wide || h === undefined) return content;
  return { ...content, h, step: cardTypeInfo(card.type)?.setStep ?? card.step };
}
