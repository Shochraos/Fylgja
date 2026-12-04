import { isValidCredential } from './fints/ing-profile';

export interface BankCredentials {
  readonly username: string;
  readonly pin: string;
}

const maxUsernameLength = 30;
const maxPinLength = 128;

export function parseBankCredentials(value: unknown): BankCredentials | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { username, pin } = value as { readonly username?: unknown; readonly pin?: unknown };
  if (typeof username !== 'string' || typeof pin !== 'string') return undefined;
  if (!isValidCredential(username, maxUsernameLength) || !isValidCredential(pin, maxPinLength)) return undefined;
  return { username, pin };
}
