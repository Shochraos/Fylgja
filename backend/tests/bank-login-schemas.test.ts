import { expect, test } from 'bun:test';
import { z } from 'zod';
import type { RunResult } from '../src/banking/run-summary';
import { credentialsBody, loginIdParam, loginResponse, lowercaseGuid, newLoginBody, renameBody } from '../src/http/bank-login-schemas';
import { runResults } from '../src/read-api/bank-login-json';

test('the login id must be a lowercase GUID', () => {
  const id = crypto.randomUUID();
  expect(loginIdParam.safeParse({ id }).data).toEqual({ id });
  expect(loginIdParam.safeParse({ id: id.toUpperCase() }).success).toBe(false);
  expect(loginIdParam.safeParse({ id: `${id.slice(0, 35)}A` }).success).toBe(false);
  expect(loginIdParam.safeParse({ id: 'not-a-uuid' }).success).toBe(false);
});

test('the request bodies refuse unknown fields', () => {
  const login = { bank: 'ing', label: 'Giro', username: 'user', pin: 'pin' };
  expect(newLoginBody.safeParse(login).success).toBe(true);
  expect(newLoginBody.safeParse({}).success).toBe(true);
  expect(newLoginBody.safeParse({ ...login, extra: 1 }).success).toBe(false);
  expect(credentialsBody.safeParse({ username: 'user', pin: 'pin' }).success).toBe(true);
  expect(credentialsBody.safeParse({ username: 'user', pin: 'pin', label: 'Giro' }).success).toBe(false);
  expect(renameBody.safeParse({ label: 'Giro' }).success).toBe(true);
  expect(renameBody.safeParse({ label: 'Giro', pin: 'pin' }).success).toBe(false);
});

type UnlistedResult = Exclude<RunResult, (typeof runResults)[number]>;

const noUnlistedResult: [UnlistedResult] extends [never] ? 'none' : UnlistedResult = 'none';

test('the login id pattern in the API description admits lowercase ids only', () => {
  const schema = z.toJSONSchema(loginIdParam) as unknown as { properties: { id: { pattern?: string } } };
  expect(schema.properties.id.pattern).toBe(lowercaseGuid.source);
  expect(new RegExp(lowercaseGuid.source).test(crypto.randomUUID().toUpperCase())).toBe(false);
});

test('the last run result, its kind and the account kind are closed sets', () => {
  expect(noUnlistedResult).toBe('none');
  expect(new Set(runResults).size).toBe(10);
  const schema = z.toJSONSchema(loginResponse) as unknown as {
    properties: {
      lastRun: { anyOf: { properties?: Record<string, { enum?: unknown[]; anyOf?: { enum?: unknown[] }[] }> }[] };
      accounts: { items: { properties: { kind: { anyOf: { enum?: unknown[] }[] } } } };
    };
  };
  const lastRun = schema.properties.lastRun.anyOf.find((option) => option.properties !== undefined)?.properties ?? {};
  expect(lastRun.kind?.enum).toEqual(['listing', 'sync']);
  expect(lastRun.result?.anyOf?.find((option) => option.enum !== undefined)?.enum).toEqual([...runResults]);
  expect(schema.properties.accounts.items.properties.kind.anyOf.find((option) => option.enum !== undefined)?.enum).toEqual([
    'checking',
    'savings',
    'creditCard',
  ]);
});
