export function isStorableText(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('\u0000');
}
