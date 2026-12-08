import { expect, test } from 'bun:test';
import { z } from 'zod';
import type { UserAdminStore } from '../../src/auth/auth-store';
import { setAdmin } from '../../src/auth/user-administration';
import {
  adminFlagBody,
  adminSettingsResponse,
  adminUsersResponse,
  settingsBody,
  temporaryPasswordResponse,
  userIdParam,
} from '../../src/http/admin-schemas';
import { parseSettingsUpdate } from '../../src/http/admin-settings-routes';

test('a user id is any hyphenated hex UUID, as the store accepts', () => {
  for (const id of [
    '00000000-0000-4000-8000-000000000000',
    '00000000-0000-0000-0000-000000000000',
    'ABCDEF01-2345-6789-abcd-ef0123456789',
  ]) {
    expect(userIdParam.safeParse({ id }).success).toBe(true);
  }
  for (const id of [
    'not-a-uuid',
    '',
    '00000000000040008000000000000000',
    '00000000-0000-4000-8000-00000000000g',
    ' 00000000-0000-4000-8000-000000000000',
  ]) {
    expect(userIdParam.safeParse({ id }).success).toBe(false);
  }
});

test('the admin flag must be a boolean', () => {
  expect(adminFlagBody.safeParse({ admin: true }).data).toEqual({ admin: true });
  expect(adminFlagBody.safeParse({ admin: false, extra: 1 }).data).toEqual({ admin: false });
  for (const body of [{}, { admin: 'yes' }, { admin: null }, { admin: 1 }, [], null])
    expect(adminFlagBody.safeParse(body).success).toBe(false);
});

test('the settings body allows only the known keys and leaves values to the domain', () => {
  const oidc = { issuer: ' https://id.example.test ', clientId: 'a', label: 'L' };
  for (const body of [
    {},
    { registrationOpen: true },
    { oidc: null },
    { oidc },
    { oidc: { ...oidc, clientSecret: '' } },
    { sync: { enabled: false } },
    { sync: { time: 'later' } },
    { productId: null },
    { productId: 'bad!' },
  ]) {
    expect(settingsBody.safeParse(body)).toEqual({ success: true, data: body });
  }
  const refused = [
    { registrationOpen: 'true' },
    { registrationOpen: null },
    { publicUrl: 'https://x.test' },
    { oidc: 'on' },
    { oidc: [] },
    { oidc: {} },
    { oidc: { ...oidc, extra: 1 } },
    { oidc: { ...oidc, clientSecret: 7 } },
    { oidc: { ...oidc, issuer: 7 } },
    { sync: {} },
    { sync: null },
    { sync: { enabled: 'yes' } },
    { sync: { time: 730 } },
    { sync: { enabled: true, extra: 1 } },
    { productId: 7 },
  ];
  for (const body of refused) expect(settingsBody.safeParse(body).success).toBe(false);
});

test('the published settings schema says a sync change needs at least one property', () => {
  expect(z.toJSONSchema(settingsBody, { io: 'input', unrepresentable: 'any' }).properties?.sync).toMatchObject({ minProperties: 1 });
});

test('response schemas describe the JSON the routes send', () => {
  const user = {
    id: '00000000-0000-4000-8000-000000000001',
    username: 'root',
    displayName: 'Root',
    isAdmin: true,
    disabled: false,
    hasPassword: true,
    hasIdentity: false,
    createdAt: '2026-12-04T10:00:00.000Z',
  };
  expect(adminUsersResponse.parse({ users: [user] })).toEqual({ users: [user] });
  expect(adminUsersResponse.safeParse({ users: [{ ...user, passwordHash: 'x' }] }).data).toEqual({ users: [user] });
  expect(adminUsersResponse.safeParse({ users: [{ ...user, createdAt: 'yesterday' }] }).success).toBe(false);
  expect(temporaryPasswordResponse.safeParse({ temporaryPassword: 'abc' }).success).toBe(true);
  const oidc = { issuer: 'https://id.example.test/', clientId: 'a', label: 'L', clientSecretSet: false };
  const sync = { enabled: true, time: '06:00' };
  for (const settings of [
    { registrationOpen: false, oidc: null, sync, productId: null, publicUrl: null },
    { registrationOpen: true, oidc, sync: { enabled: false, time: '23:59' }, productId: 'ABC', publicUrl: 'https://finance.example.test' },
  ]) {
    expect(adminSettingsResponse.parse(settings)).toEqual(settings);
  }
  expect(
    adminSettingsResponse.safeParse({
      registrationOpen: true,
      oidc: { ...oidc, clientSecretSet: 'yes' },
      sync,
      productId: null,
      publicUrl: null,
    }).success,
  ).toBe(false);
});

test('the settings schema and the domain parser agree on every accepted and refused body', () => {
  const oidc = { issuer: 'https://id.example.test', clientId: 'a', label: 'L' };
  const accepted = [
    {},
    { registrationOpen: false },
    { oidc: null },
    { oidc },
    { oidc: { ...oidc, clientSecret: 's' } },
    { sync: { enabled: false } },
    { sync: { time: '07:30' } },
    { productId: null },
    { productId: 'GOOD_1' },
  ];
  const refused = [
    { registrationOpen: 'true' },
    { registrationOpen: null },
    { publicUrl: 'https://x.test' },
    { oidc: 'on' },
    { oidc: [] },
    { oidc: {} },
    { oidc: { ...oidc, extra: 1 } },
    { oidc: { ...oidc, clientSecret: 7 } },
    { oidc: { ...oidc, issuer: 7 } },
    { sync: {} },
    { sync: null },
    { sync: { enabled: 'yes' } },
    { sync: { time: 730 } },
    { sync: { enabled: true, extra: 1 } },
    { productId: 7 },
  ];
  const verdicts = (bodies: readonly Record<string, unknown>[]) =>
    bodies.map(
      (body) => `${JSON.stringify(body)} ${settingsBody.safeParse(body).success} ${parseSettingsUpdate(body) !== 'invalidRequest'}`,
    );
  expect(verdicts(accepted)).toEqual(accepted.map((body) => `${JSON.stringify(body)} true true`));
  expect(verdicts(refused)).toEqual(refused.map((body) => `${JSON.stringify(body)} false false`));
});

test('the admin flag schema and setAdmin agree on every accepted and refused body', async () => {
  const store = { setAdmin: async () => 'done' } as unknown as UserAdminStore;
  const deps = { store, now: new Date('2026-12-04T10:00:00.000Z') };
  const id = '00000000-0000-4000-8000-000000000001';
  for (const body of [{ admin: true }, { admin: false }, {}, { admin: 'yes' }, { admin: null }, { admin: 1 }] as Record<
    string,
    unknown
  >[]) {
    const domain = await setAdmin(deps, id, body.admin);
    expect(`${JSON.stringify(body)} ${adminFlagBody.safeParse(body).success}`).toBe(`${JSON.stringify(body)} ${domain === 'done'}`);
  }
});
