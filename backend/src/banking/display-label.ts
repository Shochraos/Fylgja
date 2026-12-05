const displayLabelMaximum = 100;

const controlCharacter = /\p{Cc}/u;

export function parseDisplayLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const label = value.trim();
  const length = [...label].length;
  return length >= 1 && length <= displayLabelMaximum && !controlCharacter.test(label) ? label : undefined;
}
