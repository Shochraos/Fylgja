import type { Database, Transaction } from '../../src/storage/database';

function wrapped<T extends object>(target: T, beforeThen: (builder: object) => Promise<void>): T {
  const proxy: T = new Proxy(target, {
    get(inner, property) {
      const value = Reflect.get(inner, property, inner);
      if (property === 'then' && typeof value === 'function')
        return (resolve: unknown, reject: unknown) => beforeThen(inner).then(() => value.call(inner, resolve, reject));
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result = value.apply(inner, args);
        if (result === inner) return proxy;
        return result !== null && typeof result === 'object' && !(result instanceof Promise) ? wrapped(result, beforeThen) : result;
      };
    },
  });
  return proxy;
}

function renderedSql(builder: object): string {
  const render = (builder as { toSQL?: () => { sql: string } }).toSQL;
  return typeof render === 'function' ? render.call(builder).sql : '';
}

export function beforeSelect(db: Database, inject: (statement: string, position: number) => Promise<void>): Database {
  return new Proxy(db, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property !== 'transaction') return typeof value === 'function' ? value.bind(target) : value;
      return (run: (tx: Transaction) => Promise<unknown>, config?: Parameters<Database['transaction']>[1]) =>
        target.transaction((tx) => {
          let selects = 0;
          const hooked = new Proxy(tx, {
            get(inner, name) {
              const member = Reflect.get(inner, name, inner);
              if (name !== 'select') return typeof member === 'function' ? member.bind(inner) : member;
              return (...args: unknown[]) => {
                selects += 1;
                const position = selects;
                return wrapped((member as (...values: unknown[]) => object).apply(inner, args), (builder) =>
                  inject(renderedSql(builder), position),
                );
              };
            },
          });
          return run(hooked);
        }, config);
    },
  });
}
