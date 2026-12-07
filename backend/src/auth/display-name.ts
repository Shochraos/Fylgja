export const displayNameMaximum = 100;

export type ParsedDisplayName = { readonly displayName: string } | { readonly reason: 'displayNameInvalid' };

export function parseDisplayName(value: unknown): ParsedDisplayName {
  if (typeof value !== 'string') return { reason: 'displayNameInvalid' };
  const trimmed = value.trim();
  const length = [...trimmed].length;
  return length >= 1 && length <= displayNameMaximum ? { displayName: trimmed } : { reason: 'displayNameInvalid' };
}
