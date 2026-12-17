// An account or depot number as the dashboard shows it: only its last four characters.

/** `"DE89370400440532013000"` → `"••3000"`. */
export function maskedNumber(value: string): string {
  return `••${value.slice(-4)}`;
}
