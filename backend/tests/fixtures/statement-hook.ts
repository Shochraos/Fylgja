import { PgDialect } from 'drizzle-orm/pg-core';
import type { Database, Transaction } from '../../src/storage/database';

export interface RenderedStatement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

export type BeforeExecute = (statement: RenderedStatement) => Promise<void>;

const dialect = new PgDialect();

function bound<T extends object>(target: T, property: string | symbol): unknown {
  const value = Reflect.get(target, property, target);
  return typeof value === 'function' ? value.bind(target) : value;
}

function rendered(query: Parameters<Transaction['execute']>[0]): RenderedStatement {
  return typeof query === 'string' ? { sql: query, params: [] } : dialect.sqlToQuery(query.getSQL());
}

export function isLoginLockFor(statement: RenderedStatement, loginId: string): boolean {
  return (
    statement.sql.includes('pg_try_advisory_xact_lock') &&
    statement.sql.includes('finance-tracker-login:') &&
    statement.params.includes(loginId)
  );
}

export function withStatementHook(db: Database, beforeExecute: BeforeExecute): Database {
  const wrapTransaction = (tx: Transaction): Transaction =>
    new Proxy(tx, {
      get(target, property) {
        if (property !== 'execute') return bound(target, property);
        return async (...args: Parameters<Transaction['execute']>) => {
          await beforeExecute(rendered(args[0]));
          return target.execute(...args);
        };
      },
    });
  return new Proxy(db, {
    get(target, property) {
      if (property !== 'transaction') return bound(target, property);
      return (run: (tx: Transaction) => Promise<unknown>, config?: Parameters<Database['transaction']>[1]) =>
        target.transaction((tx) => run(wrapTransaction(tx)), config);
    },
  });
}
