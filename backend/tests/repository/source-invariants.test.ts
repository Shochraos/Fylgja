import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failureReasons } from '../../src/banking/fints/types';

const backendRoot = fileURLToPath(new URL('../../', import.meta.url));
const declaration = join('src', 'banking', 'fints', 'types.ts');

function sourceFiles(directory: string): string[] {
  return readdirSync(join(backendRoot, directory), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(directory, name));
}

const readSource = (file: string) => readFileSync(join(backendRoot, file), 'utf8');

test('every declared failure reason appears as a quoted literal outside its declaration, the pending ones in the pending reader', () => {
  const code = sourceFiles('src')
    .filter((file) => file !== declaration)
    .map(readSource)
    .join('\n');
  expect(failureReasons.filter((reason) => !code.includes(`'${reason}'`))).toEqual([]);
  expect(failureReasons).toContain('pendingInvalid');
  expect(failureReasons).toContain('pendingIncomplete');
  const pendingModule = readSource(join('src', 'banking', 'fints', 'ing-pending.ts'));
  for (const reason of ['pendingInvalid', 'pendingIncomplete']) expect(pendingModule).toContain(`'${reason}'`);
});

test('every SQL client in src and scripts is built from sqlOptions', () => {
  const clients = [...sourceFiles('src'), ...sourceFiles('scripts')].flatMap((file) =>
    [...readSource(file).matchAll(/new SQL\(([^\n]*)/g)].map((match) => ({ file, call: match[1] ?? '' })),
  );
  expect(clients.length).toBeGreaterThan(0);
  expect(clients.filter(({ call }) => !call.includes('sqlOptions(')).map(({ file }) => file)).toEqual([]);
});

test('the account store sets transaction_timeout only where the server knows the setting', () => {
  const source = readSource(join('src', 'storage', 'postgres-account-store.ts'));
  const guarded = "select set_config('transaction_timeout', '0', true) from pg_settings where name = 'transaction_timeout'";
  expect(source).toContain(guarded);
  expect(source.split(guarded).join('').replaceAll('idle_in_transaction_session_timeout', '')).not.toContain('transaction_timeout');
});

test('the account store bounds an idle held transaction at ten minutes instead of disabling the limit', () => {
  const source = readSource(join('src', 'storage', 'postgres-account-store.ts'));
  expect(source.match(/idle_in_transaction_session_timeout[^`]*/g)).toEqual(["idle_in_transaction_session_timeout = '10min'"]);
});

test('OIDC settings have no save step of their own, so they are written only through the config store update', async () => {
  expect(Object.keys(await import('../../src/auth/oidc-settings'))).not.toContain('saveOidcSettings');
});
