import { type ScaledDecimal, scaledDecimal } from '../decimals/scaled-decimal';

function rescaled(decimal: ScaledDecimal, scale: number): bigint {
  return decimal.value * 10n ** BigInt(scale - decimal.scale);
}

export function roundHalfAwayFromZero(value: bigint, divisor: bigint): bigint {
  const magnitude = value < 0n ? -value : value;
  const quotient = magnitude / divisor;
  const rounded = (magnitude % divisor) * 2n >= divisor ? quotient + 1n : quotient;
  return value < 0n ? -rounded : rounded;
}

export function decimalProduct(left: string, right: string): ScaledDecimal | undefined {
  const a = scaledDecimal(left);
  const b = scaledDecimal(right);
  if (!a || !b) return undefined;
  return { value: a.value * b.value, scale: a.scale + b.scale };
}

export function decimalSum(values: readonly ScaledDecimal[]): ScaledDecimal {
  const scale = Math.max(0, ...values.map((value) => value.scale));
  return { value: values.reduce((sum, value) => sum + rescaled(value, scale), 0n), scale };
}

export function roundedMinor(decimal: ScaledDecimal, digits: number): bigint | undefined {
  if (!Number.isInteger(digits) || digits < 0) return undefined;
  if (decimal.scale <= digits) return rescaled(decimal, digits);
  return roundHalfAwayFromZero(decimal.value, 10n ** BigInt(decimal.scale - digits));
}

export function productMinor(left: string, right: string, digits: number): bigint | undefined {
  const product = decimalProduct(left, right);
  return product ? roundedMinor(product, digits) : undefined;
}

const monthsPerYearInHundredthPercent = 120000n;

/** `base` after `months` months at the nominal yearly `returnPercent`, compounded monthly, rounded once. */
export function compoundedValue(base: bigint, returnPercent: string, months: number): bigint | undefined {
  const rate = scaledDecimal(returnPercent);
  if (!rate || rate.scale > 2 || !Number.isSafeInteger(months) || months < 0) return undefined;
  const factor = monthsPerYearInHundredthPercent + rescaled(rate, 2);
  const exponent = BigInt(months);
  return roundHalfAwayFromZero(base * factor ** exponent, monthsPerYearInHundredthPercent ** exponent);
}
