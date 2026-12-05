const decimalParts = /^(-?)(\d+)(?:\.(\d+))?$/;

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
