// What each size step of a card shows, where the step changes a count the
// card asks the API for. A card that follows its content shows its stored step;
// one of a set height shows its type's `setStep` (`shown-card.ts`) and scrolls.
// Step 1 is the usual card, except Recent transactions, which starts at step 0,
// five rows. Chart heights stay literal class names at each card, where the
// design lint can read them.

/** The value of `step` in `values`, held to the first and the last step. */
export function atStep<const V extends readonly [unknown, ...unknown[]]>(values: V, step: number): V[number] {
  const index = Math.min(Math.max(Math.trunc(step), 0), values.length - 1);
  return values[index] ?? values[0];
}

/** Coming up's entries per step; 5 is the API's fallback, which the card used before it had steps. */
export const comingUpLimits = [3, 5, 10] as const;

/** Recent transactions' entries per step. */
export const recentLimits = [5, 10, 20] as const;

/** An Account card's entries per step. */
export const accountEntryLimits = [3, 5, 10] as const;

/** A Depot card's holdings per step; the last one lists them all. */
export const holdingLimits = [3, 8, Number.POSITIVE_INFINITY] as const;

/** The Transactions card's page size per step, with roomy and with compact tables; at most the API's 50. */
export const transactionPageSizes = [
  { roomy: 10, compact: 10 },
  { roomy: 25, compact: 40 },
  { roomy: 50, compact: 50 },
] as const;

/** Month by month's tiles at step 0: the current month and the next five. */
export const shortMonthCount = 6;
