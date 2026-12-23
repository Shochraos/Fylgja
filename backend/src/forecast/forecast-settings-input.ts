import { z } from 'zod';
import { parseDisplayLabel } from '../banking/display-label';
import { isCanonicalDecimal } from '../banking/fints/swift-decimal';
import { isCalendarDate } from '../dates/calendar-date';
import { scaledDecimal } from '../decimals/scaled-decimal';
import { type Assumptions, eventRepeats, spendingBasisChoices } from './forecast-types';

export const maxEventsPerUser = 200;

export const maxForecastAmount = 10n ** 12n;

export const defaultAssumptions: Assumptions = {
  spendingBasis: 'automatic',
  monthlyIncomeMinor: null,
  investmentReturn: '0',
  cashWarningMinor: null,
};

const earliestEventDay = '1900-01-01';

const returnScale = 2;

const maxReturnHundredths = 5000n;

const canonicalInteger = /^(0|-?[1-9][0-9]*)$/;

export type ForecastInputReason = 'nameInvalid' | 'dayInvalid' | 'amountInvalid' | 'currencyInvalid' | 'invalidRequest';

const fieldReasons: Readonly<Record<string, ForecastInputReason>> = {
  name: 'nameInvalid',
  day: 'dayInvalid',
  amountMinor: 'amountInvalid',
  currency: 'currencyInvalid',
  monthlyIncomeMinor: 'amountInvalid',
  cashWarningMinor: 'amountInvalid',
};

/** The pattern aborts: a later check would still run after a failed one, and BigInt throws on text that is no number. */
function boundedAmount(min: bigint) {
  return z
    .string()
    .regex(canonicalInteger, { abort: true })
    .refine((text) => BigInt(text) >= min && BigInt(text) <= maxForecastAmount)
    .transform((text) => BigInt(text));
}

function isReturnRate(text: string): boolean {
  const rate = isCanonicalDecimal(text) ? scaledDecimal(text) : undefined;
  if (rate === undefined || rate.scale > returnScale) return false;
  const hundredths = rate.value * 10n ** BigInt(returnScale - rate.scale);
  return hundredths >= -maxReturnHundredths && hundredths <= maxReturnHundredths;
}

const eventName = z.string().transform((value, context) => {
  const name = parseDisplayLabel(value);
  if (name !== undefined) return name;
  context.addIssue({ code: 'custom', message: 'nameInvalid' });
  return z.NEVER;
});

const eventFields = {
  name: eventName,
  day: z.iso.date().refine((value) => isCalendarDate(value) && value >= earliestEventDay),
  amountMinor: boundedAmount(-maxForecastAmount).refine((amount) => amount !== 0n),
  currency: z.string().regex(/^[A-Z]{3}$/),
  repeat: z.enum(eventRepeats),
};

export const plannedEventSchema = z.strictObject(eventFields);

export const plannedEventChangeSchema = z
  .strictObject({
    name: eventFields.name.exactOptional(),
    day: eventFields.day.exactOptional(),
    amountMinor: eventFields.amountMinor.exactOptional(),
    currency: eventFields.currency.exactOptional(),
    repeat: eventFields.repeat.exactOptional(),
  })
  .refine((change) => Object.keys(change).length > 0);

export const assumptionsSchema = z.strictObject({
  spendingBasis: z.enum(spendingBasisChoices),
  monthlyIncomeMinor: boundedAmount(0n).nullable(),
  investmentReturn: z.string().refine(isReturnRate),
  cashWarningMinor: boundedAmount(0n).nullable(),
});

export type NewPlannedEvent = z.output<typeof plannedEventSchema>;

export type PlannedEventChange = z.output<typeof plannedEventChangeSchema>;

type IssuePath = readonly (PropertyKey | { readonly key: PropertyKey })[];

/** A malformed body answers invalidRequest; otherwise the first failing field names the reason. */
export function forecastInputReason(issues: readonly { readonly path?: IssuePath | undefined }[]): ForecastInputReason {
  const fields = issues.map(({ path }) => {
    const head = path?.[0];
    return typeof head === 'object' ? head.key : head;
  });
  if (fields.some((field) => field === undefined)) return 'invalidRequest';
  const first = fields[0];
  return (typeof first === 'string' ? fieldReasons[first] : undefined) ?? 'invalidRequest';
}
