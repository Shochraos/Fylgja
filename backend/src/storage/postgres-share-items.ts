import { and, eq, type SQL } from 'drizzle-orm';
import type { AccessRole } from '../access/item-access';
import type { ShareKind } from '../access/share-rules';
import type { Transaction } from './database';
import { removeUserAssignmentsOnAccount } from './postgres-account-assignments';
import { accountAccess, accounts, bankLogins, depotAccess, depots, manualAccountAccess, manualAccounts } from './schema';

export interface NewAccessRow {
  readonly itemId: string;
  readonly userId: string;
  readonly role: AccessRole;
  readonly grantedBy: string;
  readonly grantedAt: Date;
}

type AccessTable = typeof accountAccess | typeof depotAccess | typeof manualAccountAccess;

export interface ShareItemTables {
  readonly item: typeof accounts | typeof depots | typeof manualAccounts;
  readonly itemId: typeof accounts.id | typeof depots.id | typeof manualAccounts.id;
  readonly access: AccessTable;
  readonly accessItemId: typeof accountAccess.accountId | typeof depotAccess.depotId | typeof manualAccountAccess.accountId;
  readonly userId: AccessTable['userId'];
  readonly role: AccessTable['role'];
  readonly grantedBy: AccessTable['grantedBy'];
  readonly grantedAt: AccessTable['grantedAt'];
  readonly insert: (tx: Transaction, row: NewAccessRow) => Promise<unknown>;
  readonly holder: (tx: Transaction, itemId: string) => Promise<string | null>;
  readonly removeAssignments: (tx: Transaction, userId: string, itemId: string) => Promise<void>;
}

async function accountHolder(tx: Transaction, accountId: string): Promise<string | null> {
  const [row] = await tx
    .select({ userId: bankLogins.userId })
    .from(accounts)
    .innerJoin(bankLogins, eq(bankLogins.id, accounts.loginId))
    .where(eq(accounts.id, accountId));
  return row?.userId ?? null;
}

async function noHolder(): Promise<null> {
  return null;
}

async function noAssignments(): Promise<void> {}

const accountTables: ShareItemTables = {
  item: accounts,
  itemId: accounts.id,
  access: accountAccess,
  accessItemId: accountAccess.accountId,
  userId: accountAccess.userId,
  role: accountAccess.role,
  grantedBy: accountAccess.grantedBy,
  grantedAt: accountAccess.grantedAt,
  insert: (tx, { itemId, ...row }) => tx.insert(accountAccess).values({ accountId: itemId, ...row }),
  holder: accountHolder,
  removeAssignments: removeUserAssignmentsOnAccount,
};

const depotTables: ShareItemTables = {
  item: depots,
  itemId: depots.id,
  access: depotAccess,
  accessItemId: depotAccess.depotId,
  userId: depotAccess.userId,
  role: depotAccess.role,
  grantedBy: depotAccess.grantedBy,
  grantedAt: depotAccess.grantedAt,
  insert: (tx, { itemId, ...row }) => tx.insert(depotAccess).values({ depotId: itemId, ...row }),
  holder: noHolder,
  removeAssignments: noAssignments,
};

const manualAccountTables: ShareItemTables = {
  item: manualAccounts,
  itemId: manualAccounts.id,
  access: manualAccountAccess,
  accessItemId: manualAccountAccess.accountId,
  userId: manualAccountAccess.userId,
  role: manualAccountAccess.role,
  grantedBy: manualAccountAccess.grantedBy,
  grantedAt: manualAccountAccess.grantedAt,
  insert: (tx, { itemId, ...row }) => tx.insert(manualAccountAccess).values({ accountId: itemId, ...row }),
  holder: noHolder,
  removeAssignments: noAssignments,
};

const tablesByKind: Readonly<Record<ShareKind, ShareItemTables>> = {
  account: accountTables,
  depot: depotTables,
  manualAccount: manualAccountTables,
};

export function shareItemTables(kind: ShareKind): ShareItemTables {
  return tablesByKind[kind];
}

export function accessRow(tables: ShareItemTables, itemId: string, userId: string): SQL | undefined {
  return and(eq(tables.accessItemId, itemId), eq(tables.userId, userId));
}
