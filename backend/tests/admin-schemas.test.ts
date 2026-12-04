import { expect, test } from 'bun:test';
import {
  adminFlagBody,
  adminSettingsResponse,
  adminUsersResponse,
  settingsBody,
  temporaryPasswordResponse,
  userIdParam,
} from '../src/http/admin-schemas';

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
  for (const body of [{}, { registrationOpen: true }, { oidc: null }, { oidc }, { oidc: { ...oidc, clientSecret: '' } }]) {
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
  ];
  for (const body of refused) expect(settingsBody.safeParse(body).success).toBe(false);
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
  for (const settings of [
    { registrationOpen: false, oidc: null, publicUrl: null },
    { registrationOpen: true, oidc, publicUrl: 'https://finance.example.test' },
  ]) {
    expect(adminSettingsResponse.parse(settings)).toEqual(settings);
  }
  expect(
    adminSettingsResponse.safeParse({ registrationOpen: true, oidc: { ...oidc, clientSecretSet: 'yes' }, publicUrl: null }).success,
  ).toBe(false);
});
