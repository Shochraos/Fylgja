const minimumLength = 12;
const maximumLength = 256;

export function normalizePassword(text: string): string {
  return text.normalize('NFC');
}

export function isAcceptablePassword(text: string): boolean {
  const length = [...normalizePassword(text)].length;
  return length >= minimumLength && length <= maximumLength;
}
