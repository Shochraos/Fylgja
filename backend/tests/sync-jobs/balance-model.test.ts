import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathDays } from '../../src/forecast/balance-path';
import { balanceModelDidNotAnswer, pythonBalanceModel } from '../../src/ml/balance-model';
import { withProgram } from '../fixtures/shell-program';

const series = [[9007199254740993n, -9007199254740993n], [0n]];

const line = (value: number) => Array<number>(pathDays).fill(value);

const path = { low: line(-20), middle: line(-10), high: line(0) };

const good = { version: 1, model: 'model@1', paths: [path, path] };

async function answered(output: string) {
  const lines: string[] = [];
  return withProgram(`cat > "$(dirname "$0")/request"; cat <<'END'\n${output}\nEND`, async (program, folder) => {
    const answer = await pythonBalanceModel(program, { log: (text) => lines.push(text) }).ask(series, new AbortController().signal);
    return { answer, lines, request: await readFile(join(folder, 'request'), 'utf8') };
  });
}

test('the model gets the exact balances and nothing else, and its whole numbers come back as amounts', async () => {
  const { answer, lines, request } = await answered(JSON.stringify(good));
  expect(request).toBe('{"version":1,"series":[[9007199254740993,-9007199254740993],[0]]}');
  const amounts = (value: bigint) => Array<bigint>(pathDays).fill(value);
  const expected = { low: amounts(-20n), middle: amounts(-10n), high: amounts(0n) };
  expect(answer).toEqual({ model: 'model@1', paths: [expected, expected] });
  expect(lines).toEqual([]);
});

test.each([
  ['no JSON', '12345'.repeat(3)],
  ['another version', { ...good, version: 2 }],
  ['an unknown key', { ...good, note: 'x' }],
  ['too few paths', { ...good, paths: [path] }],
  ['a path that is too short', { ...good, paths: [path, { ...path, high: line(0).slice(1) }] }],
  ['a fraction', { ...good, paths: [path, { ...path, middle: line(-10.5) }] }],
  ['a number that is not exact', { ...good, paths: [path, { ...path, high: line(2 ** 53) }] }],
  ['a range beside its middle', { ...good, paths: [path, { ...path, low: line(-9) }] }],
])('%s makes the model unavailable, with one line that names no amount', async (_, output) => {
  const { answer, lines } = await answered(typeof output === 'string' ? output : JSON.stringify(output));
  expect({ answer, lines }).toEqual({ answer: 'unavailable', lines: [balanceModelDidNotAnswer] });
});

test('without an interpreter, or once the server stops, the model is unavailable without a line', async () => {
  const lines: string[] = [];
  const log = (text: string) => void lines.push(text);
  const without = pythonBalanceModel(undefined, { log });
  expect([without.available, await without.ask(series, new AbortController().signal)]).toEqual([false, 'unavailable']);
  expect(await withProgram('exec sleep 60', (program) => pythonBalanceModel(program, { log }).ask(series, AbortSignal.abort()))).toBe(
    'unavailable',
  );
  expect(lines).toEqual([]);
});
