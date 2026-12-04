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

export function minorUnits(decimal: string, digits: number): bigint | undefined {
  if (!Number.isInteger(digits) || digits < 0 || !isCanonicalDecimal(decimal)) return undefined;
  const match = decimalParts.exec(decimal);
  const fraction = match?.[3] ?? '';
  if (!match?.[2] || fraction.length > digits) return undefined;
  const minor = BigInt(match[2] + fraction.padEnd(digits, '0'));
  return match[1] === '-' ? -minor : minor;
}
