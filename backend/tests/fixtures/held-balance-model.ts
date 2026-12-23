import { pathDays } from '../../src/forecast/balance-path';
import type { BalanceModel, BalancePaths } from '../../src/ml/balance-model';

interface Asked {
  readonly series: readonly (readonly bigint[])[];
  /** Ends the call: every balance changes by this much a day, give or take one minor unit a day. */
  readonly answer: (perDay: bigint) => void;
  readonly refuse: () => void;
}

export function pathsBy(perDay: bigint, count: number): BalancePaths {
  const line = (change: bigint) => Array.from({ length: pathDays }, (_, index) => change * BigInt(index + 1));
  const path = { low: line(perDay - 1n), middle: line(perDay), high: line(perDay + 1n) };
  return { model: 'held@1', paths: Array.from({ length: count }, () => path) };
}

/** A balance model that answers when the test says so, or never. An abort ends a call as it does for the real one. */
export function heldBalanceModel(): {
  readonly model: BalanceModel;
  readonly asked: readonly Asked[];
  readonly nextCall: (count: number) => Promise<Asked>;
} {
  const asked: Asked[] = [];
  const model: BalanceModel = {
    available: true,
    ask(series, signal) {
      return new Promise((resolve) => {
        const refuse = () => resolve('unavailable');
        signal.addEventListener('abort', refuse);
        asked.push({ series, refuse, answer: (perDay) => resolve(pathsBy(perDay, series.length)) });
      });
    },
  };
  const nextCall = async (count: number): Promise<Asked> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const call = asked[count - 1];
      if (call !== undefined) return call;
      await Bun.sleep(10);
    }
    throw new Error(`the balance model was not asked ${count} times`);
  };
  return { model, asked, nextCall };
}
