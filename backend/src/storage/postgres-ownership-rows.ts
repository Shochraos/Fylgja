import { eq, inArray, sql } from 'drizzle-orm';
import type { Transaction } from './database';
import { requireReadCommitted } from './read-committed';
import { accountAccess, accounts, bankLogins, depotAccess, depots, users } from './schema';

export interface OwnedItem {
  readonly kind: 'account' | 'depot';
  readonly id: string;
}

const tables = {
  account: { items: accounts, access: accountAccess, itemColumn: sql.raw('account_id') },
  depot: { items: depots, access: depotAccess, itemColumn: sql.raw('depot_id') },
};

export async function grantHolderOwnership(tx: Transaction, item: OwnedItem, loginId: string): Promise<void> {
  const { items, access, itemColumn } = tables[item.kind];
  await requireReadCommitted(tx);
  const holder = tx.select({ id: bankLogins.userId }).from(bankLogins).where(eq(bankLogins.id, loginId));
  await tx.select({ id: users.id }).from(users).where(inArray(users.id, holder)).for('key share');
  await tx.execute(sql`
    insert into ${access} (${itemColumn}, user_id, role)
    select ${items.id}, ${bankLogins.userId}, 'owner'
    from ${items} inner join ${bankLogins} on ${bankLogins.id} = ${items.loginId}
    where ${items.id} = ${item.id} and ${items.loginId} = ${loginId} and ${bankLogins.userId} is not null
    for share of ${items}
    on conflict do nothing`);
}
