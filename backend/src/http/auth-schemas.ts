import { z } from 'zod';
import { preferencesResponse } from './preference-schemas';

export const newUserBody = z.object({
  username: z.unknown().optional(),
  password: z.unknown().optional(),
  displayName: z.unknown().optional(),
});

export const loginBody = z.object({ username: z.unknown().optional(), password: z.unknown().optional() });

export const passwordBody = z.object({ current: z.unknown().optional(), next: z.unknown().optional() });

export const userResponse = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  isAdmin: z.boolean(),
  mustChangePassword: z.boolean(),
  hasPassword: z.boolean(),
  passwordChangedAt: z.iso.datetime().nullable(),
});

export const signedInResponse = z.object({ user: userResponse });

export const meResponse = z.object({ user: userResponse, hasPhoto: z.boolean(), preferences: preferencesResponse });

export const authOptionsResponse = z.object({
  registration: z.boolean(),
  oidc: z.object({ label: z.string() }).nullable(),
});
