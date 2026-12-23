import { z } from 'zod';
import { type BalancePath, pathDays } from '../forecast/balance-path';
import { callPython } from './python-call';
import { type PythonModelOptions, parsedJson } from './python-model';

export interface BalancePaths {
  readonly model: string;
  /** One path per series, in the order they were asked. */
  readonly paths: readonly Omit<BalancePath, 'through'>[];
}

export interface BalanceModel {
  /** Whether there is an interpreter to ask. */
  readonly available: boolean;
  /** Forecasts every series of daily balances, the oldest first, on its own. The signal ends the call without an answer. */
  ask(series: readonly (readonly bigint[])[], signal: AbortSignal): Promise<BalancePaths | 'unavailable'>;
}

export const balanceModelDidNotAnswer = 'Cash forecast: the model did not answer, so the last forecast or the averages are used.';

const version = 1;

const answerTimeoutMs = 120_000;

const changes = z.array(z.int()).length(pathDays);

const pathSchema = z
  .strictObject({ low: changes, middle: changes, high: changes })
  .refine(({ low, middle, high }) => middle.every((value, index) => (low[index] ?? value) <= value && value <= (high[index] ?? value)));

const answerSchema = z.strictObject({
  version: z.literal(version),
  model: z.string().min(1),
  paths: z.array(pathSchema),
});

/** The amounts are written as their exact digits, never through a number. */
function requestText(series: readonly (readonly bigint[])[]): string {
  return `{"version":${version},"series":[${series.map((balances) => `[${balances.join(',')}]`).join(',')}]}`;
}

function pathsFrom(output: string, count: number): BalancePaths | undefined {
  const parsed = answerSchema.safeParse(parsedJson(output));
  if (!parsed.success || parsed.data.paths.length !== count) return undefined;
  const { model, paths } = parsed.data;
  return {
    model,
    paths: paths.map(({ low, middle, high }) => ({ low: low.map(BigInt), middle: middle.map(BigInt), high: high.map(BigInt) })),
  };
}

/** The balance model of `ml/`, run by this interpreter for each call. Without one it never answers. */
export function pythonBalanceModel(python: string | undefined, { log, timeoutMs = answerTimeoutMs }: PythonModelOptions): BalanceModel {
  return {
    available: python !== undefined,
    async ask(series, signal) {
      if (python === undefined) return 'unavailable';
      const output = await callPython({ python, module: 'fylgja_ml.balances', input: requestText(series), timeoutMs, signal });
      const answer = output === undefined ? undefined : pathsFrom(output, series.length);
      if (answer !== undefined) return answer;
      if (!signal.aborted) log(balanceModelDidNotAnswer);
      return 'unavailable';
    },
  };
}
