import type { RecoveryResult } from '../banking/account-store';
import type { Database } from '../storage/database';
import { loadLoginStores } from './login-stores';

const unreadable: RecoveryResult = Object.freeze({ kind: 'failed', reason: 'stateUnreadable' });

export async function recoverLoginRun(db: Database, sessionKey: CryptoKey, loginId: string): Promise<RecoveryResult> {
  let stores: Awaited<ReturnType<typeof loadLoginStores>>;
  try {
    stores = await loadLoginStores(db, sessionKey, loginId);
  } catch {
    return unreadable;
  }
  if (stores === undefined) return unreadable;
  return stores.bankStore.recoverInterruptedRun(stores.loginKey, { acknowledgeUnknownOutcome: true });
}
