import { isSession } from '../banking/state-values';
import { openText } from '../crypto/sealed-text';

export type OpenedSession =
  | { readonly kind: 'opened'; readonly session: string }
  | { readonly kind: 'formatUnknown' }
  | { readonly kind: 'unreadable' };

const formatUnknown: OpenedSession = Object.freeze({ kind: 'formatUnknown' });
const unreadable: OpenedSession = Object.freeze({ kind: 'unreadable' });

// The one check a bank login run and a credential save use to decide whether a stored FinTS session opens.
export async function openStoredSession(key: CryptoKey, loginKey: string, sealed: Uint8Array): Promise<OpenedSession> {
  const opened = await openText(key, loginKey, sealed);
  if (opened.kind === 'unknownFormat') return formatUnknown;
  return opened.kind === 'opened' && isSession(opened.text) ? { kind: 'opened', session: opened.text } : unreadable;
}
