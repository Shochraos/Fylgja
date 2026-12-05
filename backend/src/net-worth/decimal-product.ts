const decimalPattern = /^(-?)(\d+)(?:\.(\d+))?$/;

interface ScaledInteger {
  readonly value: bigint;
  readonly scale: number;
}

function scaled(text: string): ScaledInteger | undefined {
  const match = decimalPattern.exec(text);
  if (!match?.[2]) return undefined;
  const fraction = match[3] ?? '';
  const magnitude = BigInt(match[2] + fraction);
  return { value: match[1] === '-' ? -magnitude : magnitude, scale: fraction.length };
}

function roundHalfAwayFromZero(value: bigint, divisor: bigint): bigint {
  const magnitude = value < 0n ? -value : value;
  const quotient = magnitude / divisor;
  const rounded = (magnitude % divisor) * 2n >= divisor ? quotient + 1n : quotient;
  return value < 0n ? -rounded : rounded;
}

export function productMinor(left: string, right: string, digits: number): bigint | undefined {
  const a = scaled(left);
  const b = scaled(right);
  if (!a || !b || !Number.isInteger(digits) || digits < 0) return undefined;
  const product = a.value * b.value;
  const scale = a.scale + b.scale;
  if (scale <= digits) return product * 10n ** BigInt(digits - scale);
  return roundHalfAwayFromZero(product, 10n ** BigInt(scale - digits));
}
