import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failureReasons } from '../../src/banking/fints/types';

const sources = fileURLToPath(new URL('../../src/', import.meta.url));
const declaration = join('banking', 'fints', 'types.ts');

function producers(): string {
  return readdirSync(sources, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && name !== declaration)
    .map((name) => readFileSync(join(sources, name), 'utf8'))
    .join('\n');
}

test('declares the pending reasons', () => {
  expect(failureReasons).toContain('pendingInvalid');
  expect(failureReasons).toContain('pendingIncomplete');
  const pendingModule = readFileSync(join(sources, 'banking', 'fints', 'ing-pending.ts'), 'utf8');
  for (const reason of ['pendingInvalid', 'pendingIncomplete']) expect(pendingModule).toContain(`'${reason}'`);
});

test('every declared failure reason is produced somewhere in the backend', () => {
  const code = producers();
  expect(failureReasons.filter((reason) => !code.includes(`'${reason}'`))).toEqual([]);
});
