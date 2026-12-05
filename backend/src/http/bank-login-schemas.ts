import { z } from 'zod';

const labelMaximum = 100;

const controlCharacter = /\p{Cc}/u;

const loginLabel = z
  .string()
  .trim()
  .refine((label) => {
    const length = [...label].length;
    return length >= 1 && length <= labelMaximum && !controlCharacter.test(label);
  });

export function parseLoginLabel(value: unknown): string | undefined {
  const parsed = loginLabel.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export const loginIdParam = z.object({ id: z.guid().refine((id) => id === id.toLowerCase()) });

export const newLoginBody = z.strictObject({
  bank: z.unknown().optional(),
  label: z.unknown().optional(),
  username: z.unknown().optional(),
  pin: z.unknown().optional(),
});

export const renameBody = z.strictObject({ label: z.unknown().optional() });

export const credentialsBody = z.strictObject({ username: z.unknown().optional(), pin: z.unknown().optional() });

const timestamp = z.iso.datetime();

const runKind = z.enum(['listing', 'sync']);

const trackedAccount = z.object({
  id: z.string(),
  displayName: z.string(),
  iban: z.string(),
  kind: z.string().nullable(),
  through: z.iso.date().nullable(),
  lastResult: z.string().nullable(),
  lastReason: z.string().nullable(),
});

const trackedDepot = z.object({
  id: z.string(),
  displayName: z.string(),
  depotNumber: z.string(),
  through: z.iso.date().nullable(),
  lastResult: z.string().nullable(),
  lastReason: z.string().nullable(),
});

export const loginResponse = z.object({
  id: z.string(),
  bank: z.literal('ing'),
  label: z.string(),
  credentials: z.enum(['stored', 'missing', 'unreadable']),
  authHalted: z.boolean(),
  approvalNeededSince: timestamp.nullable(),
  interrupted: z.boolean(),
  run: z.object({ kind: runKind, startedAt: timestamp.nullable() }).nullable(),
  lastRun: z
    .object({
      kind: runKind,
      startedAt: timestamp,
      finishedAt: timestamp.nullable(),
      result: z.string().nullable(),
      reason: z.string().nullable(),
    })
    .nullable(),
  accounts: z.array(trackedAccount),
  depots: z.array(trackedDepot),
});

export const loginsResponse = z.object({ logins: z.array(loginResponse) });

export const recoverResponse = z.object({ result: z.enum(['recovered', 'notNeeded']) });
