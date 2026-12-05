import { ingBankCode } from '../banking/fints/ing-account-match';
import type { RunKind } from '../banking/run-kind';
import type { LoginState, PostgresBankLogins } from '../storage/postgres-bank-logins';
import type { LoginRunner } from '../sync-jobs/login-runner';
import { bankLoginJson } from './bank-login-json';

type Logins = Pick<PostgresBankLogins, 'heldBankCode' | 'state' | 'list'>;

type Runner = Pick<LoginRunner, 'running' | 'start'>;

export type BankLoginJson = ReturnType<typeof bankLoginJson>;

function isVisibleBank(bankCode: string): boolean {
  return bankCode === ingBankCode;
}

function mayHaveFinishedSinceRead(state: LoginState, running: ReturnType<Runner['running']>): boolean {
  return running === undefined && state.lastRun !== null && state.lastRun.finishedAt === null;
}

export class BankLoginReads {
  readonly #logins: Logins;
  readonly #runner: Runner;
  readonly #clock: () => Date;

  constructor(logins: Logins, runner: Runner, clock: () => Date) {
    this.#logins = logins;
    this.#runner = runner;
    this.#clock = clock;
  }

  async held(userId: string, loginId: string): Promise<boolean> {
    const bankCode = await this.#logins.heldBankCode(userId, loginId);
    return bankCode !== undefined && isVisibleBank(bankCode);
  }

  async login(userId: string, loginId: string): Promise<BankLoginJson | undefined> {
    const running = this.#runner.running(loginId);
    const state = await this.#logins.state(userId, loginId);
    return state === undefined || !isVisibleBank(state.bankCode) ? undefined : bankLoginJson(state, running, this.#clock());
  }

  async logins(userId: string): Promise<readonly BankLoginJson[]> {
    const states = (await this.#logins.list(userId)).filter((state) => isVisibleBank(state.bankCode));
    const logins = await Promise.all(
      states.map((state) => {
        const running = this.#runner.running(state.id);
        return mayHaveFinishedSinceRead(state, running) ? this.login(userId, state.id) : bankLoginJson(state, running, this.#clock());
      }),
    );
    return logins.filter((login) => login !== undefined);
  }

  async start(userId: string, loginId: string, kind: RunKind): Promise<BankLoginJson | 'runInProgress' | 'notFound'> {
    if (this.#runner.start(loginId, kind) === 'runInProgress') return 'runInProgress';
    return (await this.login(userId, loginId)) ?? 'notFound';
  }
}
