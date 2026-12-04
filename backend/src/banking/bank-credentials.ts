export interface BankCredentials {
  readonly username: string;
  readonly pin: string;
}

const maxUsernameLength = 30;
const maxPinLength = 128;

export function isValidCredential(value: unknown, maxLength: number): boolean {
  return typeof value === 'string' && new RegExp(`^[\\x20-\\x7e\\xa0-\\xff]{1,${maxLength}}$`).test(value) && value.trim().length > 0;
}

export function parseBankCredentials(value: unknown): BankCredentials | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { username, pin } = value as { readonly username?: unknown; readonly pin?: unknown };
  if (typeof username !== 'string' || typeof pin !== 'string') return undefined;
  if (!isValidCredential(username, maxUsernameLength) || !isValidCredential(pin, maxPinLength)) return undefined;
  return { username, pin };
}
