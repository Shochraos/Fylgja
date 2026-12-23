export const recurringChoices = ['confirmed', 'dismissed'] as const;

/** What the user said about a detected monthly payment. */
export type RecurringChoice = (typeof recurringChoices)[number];
