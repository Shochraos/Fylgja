// The yearly investment return as typed, read into the canonical decimal text
// the API takes (`5`, `5.25`, `-1.5`; never `5.0`, `-0` or `+5`). The user may
// write the decimal with `.` or `,`, because the app shows numbers with either
// depending on the format; there is no grouping, as the value stays within
// −50 to 50. The digits never pass through a float.

export type ReturnInput = { readonly value: string } | { readonly problem: 'empty' | 'format' | 'range' };

/** The largest magnitude the API takes, in hundredths of a percent (`maxReturnHundredths` in backend/src/forecast/forecast-settings-input.ts). */
const maxHundredths = 5000n;

const typedReturn = /^([+\-\u2212]?)(\d*)(?:[.,](\d{1,2}))?$/;

/** `text` as the canonical return, or why it is not one. */
export function parseReturnInput(text: string): ReturnInput {
  const trimmed = text.trim();
  if (trimmed === '') return { problem: 'empty' };
  const match = typedReturn.exec(trimmed);
  if (match === null) return { problem: 'format' };
  const [, sign = '', whole = '', fraction] = match;
  if (whole === '' && fraction === undefined) return { problem: 'format' };
  const hundredths = BigInt(whole === '' ? '0' : whole) * 100n + BigInt((fraction ?? '').padEnd(2, '0'));
  if (hundredths > maxHundredths) return { problem: 'range' };
  if (hundredths === 0n) return { value: '0' };
  const digits = (hundredths % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  const negative = sign === '-' || sign === '\u2212';
  return { value: `${negative ? '-' : ''}${hundredths / 100n}${digits === '' ? '' : `.${digits}`}` };
}

/** The canonical return `value` written with the `decimal` separator the user sees: `"5.25"`, `","` → `"5,25"`. */
export function showReturn(value: string, decimal: string): string {
  return value.replace('.', decimal);
}
