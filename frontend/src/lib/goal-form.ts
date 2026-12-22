import { messageFor } from './auth-messages';
import { nameError } from './event-form';
import { forecastAmountText, readForecastAmount } from './forecast-amount-input';
import { formatFullDay } from './format';
import type { GoalAccount } from './goal-accounts';
import type { Goal } from './goal-reads';
import type { GoalChange, NewGoal } from './goal-writes';

// The goal dialog's fields and the goal or change they make. Goals take
// amounts up to the same bound as the forecast, so they share its reader.

/** The last target day the API takes (`latestTargetDay` in backend/src/goals/goal-kinds.ts). */
export const latestTargetDay = '2099-12-31';

/** What counts: bookings the user tags, or the balance of an account. */
export type GoalCounting = 'tagged' | 'balance';

export interface GoalDraft {
  readonly name: string;
  /** As typed, in the user's locale. */
  readonly target: string;
  /** Empty for none. */
  readonly targetDay: string;
  /** As typed; empty counts as nothing saved. */
  readonly starting: string;
}

export type GoalField = keyof GoalDraft;

export type GoalErrors = Readonly<Partial<Record<GoalField, string>>>;

export interface GoalFields {
  readonly name: string;
  readonly targetMinor: string;
  readonly targetDay: string | null;
  readonly startingMinor: string;
}

export interface GoalFormContext {
  readonly locale: string;
  readonly currency: string;
  readonly today: string;
  /** The day a stored goal already has, which may have passed. */
  readonly keptDay: string | null;
  /** The date control holds only part of a date, which reads as empty. */
  readonly dayIncomplete: boolean;
}

export const newGoalDraft: GoalDraft = { name: '', target: '', targetDay: '', starting: '' };

export function goalDraftOf(goal: Goal, locale: string): GoalDraft {
  return {
    name: goal.name,
    target: forecastAmountText(goal.targetMinor, goal.currency, locale),
    targetDay: goal.targetDay ?? '',
    starting: goal.startingMinor === '0' ? '' : forecastAmountText(goal.startingMinor, goal.currency, locale),
  };
}

/** The shared `dayInvalid` message names the bounds of manual balances. */
function dayMessage(locale: string): string {
  return `Choose a day from today to ${formatFullDay(latestTargetDay, locale)}.`;
}

function dayError(day: string, { locale, today, keptDay, dayIncomplete }: GoalFormContext): string | undefined {
  if (dayIncomplete) return 'Enter a full date or none.';
  if (day === '' || day === keptDay) return undefined;
  return day < today || day > latestTargetDay ? dayMessage(locale) : undefined;
}

/** What the draft says, or what to tell the user per field. */
export function readGoalDraft(
  draft: GoalDraft,
  context: GoalFormContext,
): { readonly fields: GoalFields } | { readonly errors: GoalErrors } {
  const { locale, currency } = context;
  const name = nameError(draft.name);
  const targetDay = dayError(draft.targetDay, context);
  const target = readForecastAmount(draft.target, locale, currency, 'refused');
  const starting = draft.starting.trim() === '' ? { minor: '0' } : readForecastAmount(draft.starting, locale, currency, 'allowed');
  if (name !== undefined || targetDay !== undefined || 'message' in target || 'message' in starting) {
    return {
      errors: {
        ...(name === undefined ? {} : { name }),
        ...('message' in target ? { target: target.message } : {}),
        ...(targetDay === undefined ? {} : { targetDay }),
        ...('message' in starting ? { starting: starting.message } : {}),
      },
    };
  }
  return {
    fields: {
      name: draft.name.trim(),
      targetMinor: target.minor,
      targetDay: draft.targetDay === '' ? null : draft.targetDay,
      startingMinor: starting.minor,
    },
  };
}

export function newGoalOf({ startingMinor, ...common }: GoalFields, counting: GoalCounting, account: GoalAccount): NewGoal {
  const { accountId, currency } = account;
  if (accountId === null) return { kind: 'elsewhere', currency, startingMinor, ...common };
  return counting === 'balance' ? { kind: 'balance', accountId, ...common } : { kind: 'account', accountId, startingMinor, ...common };
}

/** The fields that differ from `goal`; empty when nothing changed. `account` is the one chosen, if any. */
export function goalChangeOf(goal: Goal, fields: GoalFields, account: GoalAccount | undefined): GoalChange {
  const accountId = account?.accountId ?? null;
  return {
    ...(fields.name === goal.name ? {} : { name: fields.name }),
    ...(fields.targetMinor === goal.targetMinor ? {} : { targetMinor: fields.targetMinor }),
    ...(fields.targetDay === goal.targetDay ? {} : { targetDay: fields.targetDay }),
    ...(goal.kind === 'balance' || fields.startingMinor === goal.startingMinor ? {} : { startingMinor: fields.startingMinor }),
    ...(accountId === null || accountId === goal.account?.id ? {} : { accountId }),
  };
}

export interface GoalFailure {
  /** The field at fault; `null` shows the message above the form. */
  readonly field: GoalField | null;
  readonly message: string;
}

/** What a refused write tells the user, with texts that fit goals where the shared ones name another page's rules. */
export function goalFailure(reason: string, locale: string): GoalFailure {
  switch (reason) {
    case 'nameInvalid':
      return { field: 'name', message: messageFor(reason) };
    case 'dayInvalid':
      return { field: 'targetDay', message: dayMessage(locale) };
    case 'currencyInvalid':
      return { field: null, message: 'This account has another currency than the goal.' };
    default:
      return { field: null, message: messageFor(reason) };
  }
}
