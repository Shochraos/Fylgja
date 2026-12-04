import { and, eq, isNotNull, ne } from 'drizzle-orm';
import { type BankCredentials, parseBankCredentials } from '../banking/bank-credentials';
import { openText, sealText } from '../crypto/sealed-text';
import type { Database, Transaction } from './database';
import { bankLogins, users } from './schema';
import { loginLockQuery, tryAdvisoryXactLock } from './sync-locks';

export type OpenedCredentials =
  | { readonly kind: 'opened'; readonly credentials: BankCredentials }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unreadable' };

export type CredentialsState = 'stored' | 'missing' | 'unreadable';

export type SaveCredentialsResult = 'saved' | 'loginDuplicate' | 'syncRunning' | 'notFound';

interface LockedLogin {
  readonly userId: string | null;
  readonly bankCode: string;
  readonly credentialsCiphertext: Uint8Array | null;
}

const missing: OpenedCredentials = Object.freeze({ kind: 'missing' });
const unreadable: OpenedCredentials = Object.freeze({ kind: 'unreadable' });

export function credentialsAssociatedData(loginId: string): string {
  return `bank-login-credentials:${loginId}`;
}

function credentialsFromText(text: string): BankCredentials | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [username, pin] = value as readonly unknown[];
  return parseBankCredentials({ username, pin });
}

async function openSealed(key: CryptoKey, loginId: string, sealed: Uint8Array | null | undefined): Promise<OpenedCredentials> {
  if (sealed === null || sealed === undefined) return missing;
  const opened = await openText(key, credentialsAssociatedData(loginId), sealed);
  if (opened.kind !== 'opened') return unreadable;
  const credentials = credentialsFromText(opened.text);
  return credentials === undefined ? unreadable : { kind: 'opened', credentials };
}

async function sealedHoldsUsername(key: CryptoKey, loginId: string, sealed: Uint8Array | null, username: string): Promise<boolean> {
  const opened = await openSealed(key, loginId, sealed);
  return opened.kind === 'opened' && opened.credentials.username === username;
}

export class PostgresBankCredentials {
  readonly #db: Database;
  readonly #key: CryptoKey;

  constructor(db: Database, sessionKey: CryptoKey) {
    this.#db = db;
    this.#key = sessionKey;
  }

  async open(loginId: string): Promise<OpenedCredentials> {
    const [row] = await this.#db
      .select({ credentialsCiphertext: bankLogins.credentialsCiphertext })
      .from(bankLogins)
      .where(eq(bankLogins.id, loginId));
    return openSealed(this.#key, loginId, row?.credentialsCiphertext);
  }

  async state(loginId: string): Promise<CredentialsState> {
    const opened = await this.open(loginId);
    return opened.kind === 'opened' ? 'stored' : opened.kind;
  }

  save(loginId: string, credentials: BankCredentials): Promise<SaveCredentialsResult> {
    return this.#db.transaction(async (tx) => {
      const [login] = await tx
        .select({ userId: bankLogins.userId, bankCode: bankLogins.bankCode, credentialsCiphertext: bankLogins.credentialsCiphertext })
        .from(bankLogins)
        .where(eq(bankLogins.id, loginId))
        .for('update');
      if (login === undefined) return 'notFound';
      if (!(await tryAdvisoryXactLock(tx, loginLockQuery(loginId)))) return 'syncRunning';
      if (await this.#usernameTaken(tx, loginId, login, credentials.username)) return 'loginDuplicate';
      const keepSession = await sealedHoldsUsername(this.#key, loginId, login.credentialsCiphertext, credentials.username);
      const credentialsCiphertext = await sealText(
        this.#key,
        credentialsAssociatedData(loginId),
        JSON.stringify([credentials.username, credentials.pin]),
      );
      await tx
        .update(bankLogins)
        .set({ credentialsCiphertext, authHalted: false, updatedAt: new Date(), ...(keepSession ? {} : { sessionCiphertext: null }) })
        .where(eq(bankLogins.id, loginId));
      return 'saved';
    });
  }

  async #usernameTaken(tx: Transaction, loginId: string, login: LockedLogin, username: string): Promise<boolean> {
    if (login.userId === null) return false;
    await tx.select({ id: users.id }).from(users).where(eq(users.id, login.userId)).for('update');
    const others = await tx
      .select({ id: bankLogins.id, credentialsCiphertext: bankLogins.credentialsCiphertext })
      .from(bankLogins)
      .where(
        and(
          eq(bankLogins.userId, login.userId),
          eq(bankLogins.bankCode, login.bankCode),
          ne(bankLogins.id, loginId),
          isNotNull(bankLogins.credentialsCiphertext),
        ),
      );
    for (const other of others) {
      if (await sealedHoldsUsername(this.#key, other.id, other.credentialsCiphertext, username)) return true;
    }
    return false;
  }
}
