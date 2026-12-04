import type { Database, Transaction } from '../../src/storage/database';

export type BeforeExecute = (index: number) => Promise<void>;

function bound<T extends object>(target: T, property: string | symbol): unknown {
  const value = Reflect.get(target, property, target);
  return typeof value === 'function' ? value.bind(target) : value;
}

export function withStatementHook(db: Database, beforeExecute: BeforeExecute): Database {
  let executed = 0;
  const wrapTransaction = (tx: Transaction): Transaction =>
    new Proxy(tx, {
      get(target, property) {
        if (property !== 'execute') return bound(target, property);
        return async (...args: Parameters<Transaction['execute']>) => {
          const index = executed;
          executed += 1;
          await beforeExecute(index);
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
