import { sql } from 'drizzle-orm';
import type { Database, Transaction } from './database';
import { accountAccess, accounts, bankLogins, depotAccess, depots } from './schema';

export interface OwnedItem {
  readonly kind: 'account' | 'depot';
  readonly id: string;
}

const tables = {
  account: { items: accounts, access: accountAccess, itemColumn: sql.raw('account_id') },
  depot: { items: depots, access: depotAccess, itemColumn: sql.raw('depot_id') },
};

export async function grantHolderOwnership(tx: Database | Transaction, item: OwnedItem, loginId: string): Promise<void> {
  const { items, access, itemColumn } = tables[item.kind];
  await tx.execute(sql`
    insert into ${access} (${itemColumn}, user_id, role)
    select ${items.id}, ${bankLogins.userId}, 'owner'
    from ${items} inner join ${bankLogins} on ${bankLogins.id} = ${items.loginId}
    where ${items.id} = ${item.id} and ${items.loginId} = ${loginId} and ${bankLogins.userId} is not null
    for share of ${items}
    on conflict do nothing`);
}
