import { z } from 'zod';
import { parseDisplayLabel } from '../banking/display-label';
import { isCalendarDate } from '../dates/calendar-date';
import { latestTargetDay, maxGoalAmount } from './goal-kinds';

const canonicalAmount = /^(0|[1-9][0-9]*)$/;

export type GoalInputReason = 'nameInvalid' | 'amountInvalid' | 'dayInvalid' | 'currencyInvalid' | 'invalidRequest';

const fieldReasons: Readonly<Record<string, GoalInputReason>> = {
  name: 'nameInvalid',
  targetMinor: 'amountInvalid',
  startingMinor: 'amountInvalid',
  targetDay: 'dayInvalid',
  currency: 'currencyInvalid',
};

/** The pattern aborts: a later check would still run after a failed one, and BigInt throws on text that is no number. */
function amountFrom(min: bigint) {
  return z
    .string()
    .regex(canonicalAmount, { abort: true })
    .refine((text) => BigInt(text) >= min && BigInt(text) <= maxGoalAmount)
    .transform((text) => BigInt(text));
}

const goalName = z.string().transform((value, context) => {
  const name = parseDisplayLabel(value);
  if (name !== undefined) return name;
  context.addIssue({ code: 'custom', message: 'nameInvalid' });
  return z.NEVER;
});

const targetDay = z.iso
  .date()
  .refine((day) => isCalendarDate(day) && day <= latestTargetDay)
  .nullable();

const commonFields = { name: goalName, targetMinor: amountFrom(1n), targetDay };

const startingMinor = amountFrom(0n);

export const newGoalSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('balance'), accountId: z.guid(), ...commonFields }),
  z.strictObject({ kind: z.literal('account'), accountId: z.guid(), ...commonFields, startingMinor }),
  z.strictObject({ kind: z.literal('elsewhere'), currency: z.string().regex(/^[A-Z]{3}$/), ...commonFields, startingMinor }),
]);

export const goalChangeSchema = z
  .strictObject({
    name: goalName.exactOptional(),
    targetMinor: commonFields.targetMinor.exactOptional(),
    targetDay: targetDay.exactOptional(),
    startingMinor: startingMinor.exactOptional(),
    archived: z.boolean().exactOptional(),
    accountId: z.guid().exactOptional(),
  })
  .refine((change) => Object.keys(change).length > 0);

export type NewGoal = z.output<typeof newGoalSchema>;

export type GoalChange = z.output<typeof goalChangeSchema>;

/** A target day must not have passed, unless the goal already has it. */
export function canTarget(day: string | null, today: string, current: string | null = null): boolean {
  return day === null || day >= today || day === current;
}

type IssuePath = readonly (PropertyKey | { readonly key: PropertyKey })[];

/** A malformed body answers invalidRequest; otherwise the first failing field names the reason. */
export function goalInputReason(issues: readonly { readonly path?: IssuePath | undefined }[]): GoalInputReason {
  const fields = issues.map(({ path }) => {
    const head = path?.[0];
    return typeof head === 'object' ? head.key : head;
  });
  if (fields.some((field) => field === undefined)) return 'invalidRequest';
  const first = fields[0];
  return (typeof first === 'string' ? fieldReasons[first] : undefined) ?? 'invalidRequest';
}
