import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failureReasons } from '../src/banking/fints/types';

const sources = fileURLToPath(new URL('../src/', import.meta.url));
const readme = fileURLToPath(new URL('../../README.md', import.meta.url));
const declaration = join('banking', 'fints', 'types.ts');

function producers(): string {
  return readdirSync(sources, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && name !== declaration)
    .map((name) => readFileSync(join(sources, name), 'utf8'))
    .join('\n');
}

test('every declared failure reason is produced somewhere in the backend', () => {
  const code = producers();
  expect(failureReasons.filter((reason) => !code.includes(`'${reason}'`))).toEqual([]);
});

test('every declared failure reason is listed in the README reason table', () => {
  const table = readFileSync(readme, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('| '));
  expect(failureReasons.filter((reason) => !table.some((line) => line.includes(`\`${reason}\``)))).toEqual([]);
});

test('names the account check by what it supports', () => {
  expect(failureReasons).toContain('accountNotSupported');
});
