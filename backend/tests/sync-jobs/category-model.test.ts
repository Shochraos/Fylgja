import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PayeeExample } from '../../src/categories/sorted-payees';
import { modelDidNotAnswer, pythonCategoryModel } from '../../src/ml/category-model';
import { goalModelDidNotAnswer, pythonGoalModel } from '../../src/ml/goal-model';
import { callPython, type PythonCall } from '../../src/ml/python-call';

const callFile = fileURLToPath(new URL('../../src/ml/python-call.ts', import.meta.url));

const secret = 'private booking text';

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'fylgja-model-'));
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

/** A shell program in place of Python. */
async function program(body: string): Promise<string> {
  const path = join(folder, 'program');
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o700);
  return path;
}

function call(python: string, change: Partial<PythonCall> = {}): Promise<string | undefined> {
  return callPython({ python, module: 'example', input: 'the input', timeoutMs: 10_000, signal: new AbortController().signal, ...change });
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function pidIn(path: string): Promise<number> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const text = await readFile(path, 'utf8').catch(() => '');
    if (text.endsWith('\n')) return Number(text);
    await Bun.sleep(10);
  }
  throw new Error('the program did not start');
}

test('the program gets the input, the module as an argument and three variables, not the environment of the server', async () => {
  const python = await program('echo "$@"; cat; echo; tr "\\0" "\\n" < /proc/$$/environ');
  const server = `
    const { callPython } = await import(${JSON.stringify(callFile)});
    const signal = new AbortController().signal;
    const call = { python: ${JSON.stringify(python)}, module: 'example', input: 'the input', timeoutMs: 10_000, signal };
    process.stdout.write((await callPython(call)) ?? 'nothing');`;
  // Bun passes on the environment that a process started with, so the secrets have to be there from its start.
  const env = { PATH: process.env.PATH ?? '', DATABASE_PASSWORD: 'server-password', SESSION_KEY: 'server-session-key' };
  const child = Bun.spawn([process.execPath, '--no-env-file', '-e', server], { env, stdout: 'pipe', stderr: 'inherit' });
  const [args, input, ...environment] = (await new Response(child.stdout).text()).trim().split('\n');
  expect([args, input]).toEqual(['-I -B -m example', 'the input']);
  expect(environment.sort()).toEqual(['OMP_NUM_THREADS=1', 'OPENBLAS_NUM_THREADS=1', `PATH=${env.PATH}`]);
});

test('a program that does not end is gone after the time limit and after an abort', async () => {
  const pidFile = join(folder, 'pid');
  const python = await program(`echo $$ > ${pidFile}; exec sleep 60`);
  expect(await call(python, { timeoutMs: 300 })).toBeUndefined();
  expect(isRunning(await pidIn(pidFile))).toBe(false);

  await rm(pidFile);
  const stop = new AbortController();
  const stopped = call(python, { signal: stop.signal });
  const pid = await pidIn(pidFile);
  expect(isRunning(pid)).toBe(true);
  stop.abort();
  expect(await stopped).toBeUndefined();
  expect(isRunning(pid)).toBe(false);
  expect(await call(join(folder, 'program'), { signal: stop.signal })).toBeUndefined();
});

test('a program that has ended does not hold the call when a process it started keeps the output open', async () => {
  const pidFile = join(folder, 'pid');
  const python = await program(`sleep 60 & echo $! > ${pidFile}; echo output`);
  const answered = async (change: Partial<PythonCall>, stop?: AbortController) => {
    await rm(pidFile, { force: true });
    const answer = call(python, change);
    const child = await pidIn(pidFile);
    try {
      stop?.abort();
      const result = await Promise.race([answer, Bun.sleep(2_000).then(() => 'still waiting')]);
      return { result, childRuns: isRunning(child) };
    } finally {
      process.kill(child, 'SIGKILL');
    }
  };
  const nothing = { result: undefined, childRuns: true };
  expect(await answered({ timeoutMs: 300 })).toEqual(nothing);
  const stop = new AbortController();
  expect(await answered({ signal: stop.signal }, stop)).toEqual(nothing);
});

test('a missing program, an exit other than 0 and an endless output give nothing', async () => {
  expect(await call(join(folder, 'missing'))).toBeUndefined();
  expect(await call(await program('echo output; exit 1'))).toBeUndefined();
  const pidFile = join(folder, 'pid');
  expect(await call(await program(`echo $$ > ${pidFile}; exec yes`))).toBeUndefined();
  expect(isRunning(await pidIn(pidFile))).toBe(false);
});

const examples: readonly PayeeExample[] = ['food', 'rent'].map((label) => ({
  payee: `-|${label}`,
  text: `${secret} ${label}`,
  out: true,
  size: 8,
  label,
  weight: 1,
}));

const questions = ['first', 'second'].map((id) => ({ id, question: { text: `${secret} ${id}`, out: true, size: 9 } }));

const good = {
  version: 1,
  limits: { set: null, suggest: 0.5 },
  answers: [
    { label: 'food', confidence: 0.9 },
    { label: 'rent', confidence: 0.4 },
  ],
};

async function answered(output: string) {
  const lines: string[] = [];
  const model = pythonCategoryModel(await program(`cat > /dev/null; cat <<'END'\n${output}\nEND`), { log: (line) => lines.push(line) });
  return { answer: await model.ask(examples, questions, new AbortController().signal), lines };
}

test('the answers belong to the bookings in the order they were asked', async () => {
  expect(await answered(JSON.stringify(good))).toEqual({
    answer: {
      limits: good.limits,
      answers: new Map([
        ['first', { label: 'food', confidence: 0.9 }],
        ['second', { label: 'rent', confidence: 0.4 }],
      ]),
    },
    lines: [],
  });
});

test.each([
  ['no JSON', secret],
  ['another version', { ...good, version: 2 }],
  ['an unknown key', { ...good, note: secret }],
  ['too few answers', { ...good, answers: good.answers.slice(1) }],
  ['a label that was not sent', { ...good, answers: [good.answers[0], { label: secret, confidence: 0.4 }] }],
  ['a confidence above 1', { ...good, answers: [good.answers[0], { label: 'rent', confidence: 1.5 }] }],
  ['a limit below 0', { ...good, limits: { set: -0.1, suggest: null } }],
])('%s makes the model unavailable, with one line that names no booking', async (_, output) => {
  const text = typeof output === 'string' ? output : JSON.stringify(output);
  expect(await answered(text)).toEqual({ answer: 'unavailable', lines: [modelDidNotAnswer] });
});

test('without an interpreter, or once the server stops, the model is unavailable without a line', async () => {
  const lines: string[] = [];
  const log = (line: string) => void lines.push(line);
  expect(await pythonCategoryModel(undefined, { log }).ask(examples, questions, new AbortController().signal)).toBe('unavailable');
  expect(await pythonCategoryModel(await program('exec sleep 60'), { log }).ask(examples, questions, AbortSignal.abort())).toBe(
    'unavailable',
  );
  expect(lines).toEqual([]);
});

test('the goal model answers without limits, and is unavailable with its own line for an answer with them', async () => {
  const lines: string[] = [];
  const ask = async (output: unknown) =>
    pythonGoalModel(await program(`cat > /dev/null; cat <<'END'\n${JSON.stringify(output)}\nEND`), { log: (line) => lines.push(line) }).ask(
      examples,
      questions,
      new AbortController().signal,
    );
  const { version, answers } = good;
  expect(await ask({ version, answers })).toEqual(
    new Map([
      ['first', { label: 'food', confidence: 0.9 }],
      ['second', { label: 'rent', confidence: 0.4 }],
    ]),
  );
  expect(lines).toEqual([]);
  expect([await ask(good), await ask({ version, answers: answers.slice(1) })]).toEqual(['unavailable', 'unavailable']);
  expect(lines).toEqual([goalModelDidNotAnswer, goalModelDidNotAnswer]);
});
