import { and, eq, isNotNull, ne, sql } from 'drizzle-orm';
import { type BankCredentials, parseBankCredentials } from '../banking/bank-credentials';
import { requireValid } from '../banking/fints/checks';
import { openText, sealText } from '../crypto/sealed-text';
import type { Database, Transaction } from './database';
import { bankLogins, users } from './schema';
import { tryLoginLock } from './sync-locks';
import { isUuid } from './uuid-text';

export type OpenedCredentials =
  | { readonly kind: 'opened'; readonly credentials: BankCredentials }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unreadable' };

export type CredentialsState = 'stored' | 'missing' | 'unreadable';

export type SaveCredentialsResult = 'saved' | 'loginDuplicate' | 'syncRunning' | 'notFound';

interface LockedLogin {
  readonly id: string;
  readonly userId: string | null;
  readonly bankCode: string;
  readonly credentialsCiphertext: Uint8Array | null;
}

const missing: OpenedCredentials = Object.freeze({ kind: 'missing' });
const unreadable: OpenedCredentials = Object.freeze({ kind: 'unreadable' });

export function credentialsAssociatedData(loginId: string): string {
  return `bank-login-credentials:${loginId}`;
}

function isStoredLoginId(loginId: string): boolean {
  return isUuid(loginId) && loginId === loginId.toLowerCase();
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

async function openSealed(key: CryptoKey, storedLoginId: string, sealed: Uint8Array | null): Promise<OpenedCredentials> {
  if (sealed === null) return missing;
  const opened = await openText(key, credentialsAssociatedData(storedLoginId), sealed);
  if (opened.kind !== 'opened') return unreadable;
  const credentials = credentialsFromText(opened.text);
  return credentials === undefined ? unreadable : { kind: 'opened', credentials };
}

async function sealedHoldsUsername(key: CryptoKey, storedLoginId: string, sealed: Uint8Array | null, username: string): Promise<boolean> {
  const opened = await openSealed(key, storedLoginId, sealed);
  return opened.kind === 'opened' && opened.credentials.username === username;
}

async function requireReadCommitted(tx: Transaction): Promise<void> {
  const rows = (await tx.execute(sql`select current_setting('transaction_isolation') as level`)) as unknown as readonly {
    level: unknown;
  }[];
  requireValid(rows.length === 1 && rows[0]?.level === 'read committed', 'stateWriteFailed');
}

async function lockLoginRow(tx: Transaction, loginId: string): Promise<LockedLogin | undefined> {
  const [login] = await tx
    .select({
      id: bankLogins.id,
      userId: bankLogins.userId,
      bankCode: bankLogins.bankCode,
      credentialsCiphertext: bankLogins.credentialsCiphertext,
    })
    .from(bankLogins)
    .where(eq(bankLogins.id, loginId))
    .for('update');
  return login;
}

export class PostgresBankCredentials {
  readonly #db: Database;
  readonly #key: CryptoKey;

  constructor(db: Database, sessionKey: CryptoKey) {
    this.#db = db;
    this.#key = sessionKey;
  }

  async open(loginId: string): Promise<OpenedCredentials> {
    if (!isStoredLoginId(loginId)) return missing;
    const [row] = await this.#db
      .select({ id: bankLogins.id, credentialsCiphertext: bankLogins.credentialsCiphertext })
      .from(bankLogins)
      .where(eq(bankLogins.id, loginId));
    return row === undefined ? missing : openSealed(this.#key, row.id, row.credentialsCiphertext);
  }

  async state(loginId: string): Promise<CredentialsState> {
    const opened = await this.open(loginId);
    return opened.kind === 'opened' ? 'stored' : opened.kind;
  }

  async save(loginId: string, credentials: BankCredentials): Promise<SaveCredentialsResult> {
    if (!isStoredLoginId(loginId)) return 'notFound';
    return this.#db.transaction((tx) => this.saveInTransaction(tx, loginId, credentials), { isolationLevel: 'read committed' });
  }

  async saveInTransaction(tx: Transaction, loginId: string, credentials: BankCredentials): Promise<SaveCredentialsResult> {
    await requireReadCommitted(tx);
    if (!isStoredLoginId(loginId)) return 'notFound';
    const [present] = await tx.select({ id: bankLogins.id }).from(bankLogins).where(eq(bankLogins.id, loginId));
    if (present === undefined) return 'notFound';
    const lock = await tryLoginLock(tx, present.id);
    if (lock === 'gone') return 'notFound';
    if (lock === 'busy') return 'syncRunning';
    const login = await lockLoginRow(tx, present.id);
    if (login === undefined) return 'notFound';
    if (login.userId !== null) await tx.select({ id: users.id }).from(users).where(eq(users.id, login.userId)).for('no key update');
    if (await this.#usernameTaken(tx, login, credentials.username)) return 'loginDuplicate';
    const keepSession = await sealedHoldsUsername(this.#key, login.id, login.credentialsCiphertext, credentials.username);
    const credentialsCiphertext = await sealText(
      this.#key,
      credentialsAssociatedData(login.id),
      JSON.stringify([credentials.username, credentials.pin]),
    );
    await tx
      .update(bankLogins)
      .set({ credentialsCiphertext, authHalted: false, updatedAt: new Date(), ...(keepSession ? {} : { sessionCiphertext: null }) })
      .where(eq(bankLogins.id, login.id));
    return 'saved';
  }

  async #usernameTaken(tx: Transaction, login: LockedLogin, username: string): Promise<boolean> {
    if (login.userId === null) return false;
    const others = await tx
      .select({ id: bankLogins.id, credentialsCiphertext: bankLogins.credentialsCiphertext })
      .from(bankLogins)
      .where(
        and(
          eq(bankLogins.userId, login.userId),
          eq(bankLogins.bankCode, login.bankCode),
          ne(bankLogins.id, login.id),
          isNotNull(bankLogins.credentialsCiphertext),
        ),
      );
    for (const other of others) {
      if (await sealedHoldsUsername(this.#key, other.id, other.credentialsCiphertext, username)) return true;
    }
    return false;
  }
}
