// The name of a bank login as the API takes it: 1 to 100 characters after
// trimming, no control characters (backend/src/banking/display-label.ts).

const labelMaximum = 100;

const controlCharacter = /\p{Cc}/u;

/** Whether the trimmed `label` is a name the API accepts. */
export function isBankLabel(label: string): boolean {
  const length = [...label].length;
  return length >= 1 && length <= labelMaximum && !controlCharacter.test(label);
}
