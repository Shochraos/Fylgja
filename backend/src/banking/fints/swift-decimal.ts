const swiftPattern = /^(N?)(\d{1,15})(?:,(\d{0,10}))?$/;
const canonicalPattern = /^-?(0|[1-9]\d{0,14})(\.\d{0,9}[1-9])?$/;
const decimalParts = /^(-?)(\d+)(?:\.(\d+))?$/;

export function isCanonicalDecimal(value: unknown): value is string {
  return typeof value === 'string' && value !== '-0' && canonicalPattern.test(value);
}

export function swiftDecimal(text: string): string | undefined {
  const match = swiftPattern.exec(text);
  if (!match?.[2]) return undefined;
  const integer = match[2].replace(/^0+(?=\d)/, '');
  const fraction = (match[3] ?? '').replace(/0+$/, '');
  const magnitude = fraction === '' ? integer : `${integer}.${fraction}`;
  const decimal = match[1] === 'N' && magnitude !== '0' ? `-${magnitude}` : magnitude;
  return isCanonicalDecimal(decimal) ? decimal : undefined;
}

export interface ScaledDecimal {
  readonly value: bigint;
  readonly scale: number;
}

export function scaledDecimal(text: string): ScaledDecimal | undefined {
  const match = decimalParts.exec(text);
  if (!match?.[2]) return undefined;
  const fraction = match[3] ?? '';
  const magnitude = BigInt(match[2] + fraction);
  return { value: match[1] === '-' ? -magnitude : magnitude, scale: fraction.length };
}

export function minorUnits(decimal: string, digits: number): bigint | undefined {
  if (!Number.isInteger(digits) || digits < 0 || !isCanonicalDecimal(decimal)) return undefined;
  const scaled = scaledDecimal(decimal);
  if (!scaled || scaled.scale > digits) return undefined;
  return scaled.value * 10n ** BigInt(digits - scaled.scale);
}
