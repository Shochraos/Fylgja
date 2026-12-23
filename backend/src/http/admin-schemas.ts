import { z } from 'zod';

export const userIdParam = z.object({ id: z.guid() });

export const adminFlagBody = z.object({ admin: z.boolean() });

const oidcBody = z.strictObject({
  issuer: z.string(),
  clientId: z.string(),
  clientSecret: z.string().optional(),
  label: z.string(),
});

export const settingsBody = z.strictObject({
  registrationOpen: z.boolean().optional(),
  oidc: oidcBody.nullable().optional(),
  productId: z.string().nullable().optional(),
  forecastModel: z.boolean().optional(),
});

export const adminUserResponse = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  isAdmin: z.boolean(),
  disabled: z.boolean(),
  hasPassword: z.boolean(),
  hasIdentity: z.boolean(),
  createdAt: z.iso.datetime(),
});

export const adminUsersResponse = z.object({ users: z.array(adminUserResponse) });

export const temporaryPasswordResponse = z.object({ temporaryPassword: z.string() });

export const adminSettingsResponse = z.object({
  registrationOpen: z.boolean(),
  oidc: z.object({ issuer: z.string(), clientId: z.string(), label: z.string(), clientSecretSet: z.boolean() }).nullable(),
  productId: z.string().nullable(),
  forecastModel: z.boolean(),
  publicUrl: z.string().nullable(),
});
