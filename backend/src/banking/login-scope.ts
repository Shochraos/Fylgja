import { AsyncLocalStorage } from 'node:async_hooks';

export type LoginAlive = () => Promise<boolean>;

export interface LoginScope {
  open: boolean;
  accountActive: boolean;
  loginWritten: boolean;
  running: Promise<unknown> | undefined;
  readonly alive: LoginAlive;
}

const busy = Object.freeze({ kind: 'busy' } as const);

export class LoginScopes {
  readonly #storage = new AsyncLocalStorage<LoginScope>();

  async run<R>(alive: LoginAlive, op: (scope: LoginScope) => Promise<R>): Promise<R> {
    const scope: LoginScope = { open: true, accountActive: false, loginWritten: false, running: undefined, alive };
    try {
      return await this.#storage.run(scope, () => op(scope));
    } finally {
      scope.open = false;
      await scope.running?.catch(() => {});
    }
  }

  account<R>(run: (loginAlive: LoginAlive | undefined) => Promise<R>): Promise<R | typeof busy> {
    const scope = this.#storage.getStore();
    if (scope === undefined) return run(undefined);
    if (!scope.open || scope.accountActive || scope.loginWritten) return Promise.resolve(busy);
    scope.accountActive = true;
    const running = run(scope.alive).finally(() => {
      scope.accountActive = false;
      scope.running = undefined;
    });
    scope.running = running;
    return running;
  }
}

export function startLoginWrite(scope: LoginScope): boolean {
  if (!scope.open || scope.accountActive) return false;
  scope.loginWritten = true;
  return true;
}

export function mayOpenJournal(scope: LoginScope): boolean {
  return scope.open && !scope.accountActive && !scope.loginWritten;
}
