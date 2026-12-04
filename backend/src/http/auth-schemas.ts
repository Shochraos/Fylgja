import { z } from 'zod';

export const newUserBody = z.object({
  username: z.unknown().optional(),
  password: z.unknown().optional(),
  displayName: z.unknown().optional(),
});

export const loginBody = z.object({ username: z.unknown().optional(), password: z.unknown().optional() });

export const passwordBody = z.object({ current: z.unknown().optional(), next: z.unknown().optional() });

export const healthResponse = z.object({ ok: z.literal(true) });

export const setupStateResponse = z.object({ needed: z.boolean() });

export const userResponse = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  isAdmin: z.boolean(),
  mustChangePassword: z.boolean(),
  hasPassword: z.boolean(),
});

export const signedInResponse = z.object({ user: userResponse });

export const authOptionsResponse = z.object({
  registration: z.boolean(),
  oidc: z.object({ label: z.string() }).nullable(),
});
