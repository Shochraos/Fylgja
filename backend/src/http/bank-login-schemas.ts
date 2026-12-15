import { z } from 'zod';
import { accountKinds } from '../banking/account-kind';
import { runKinds } from '../banking/run-kind';
import { runResults } from '../banking/run-summary';
import { webSignInStatuses } from '../banking/web-sign-in';
import { clockTimePattern } from '../sync-jobs/sync-time';

export const lowercaseGuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const loginIdParam = z.object({ id: z.string().regex(lowercaseGuid) });

export const newLoginBody = z.strictObject({
  bank: z.unknown().optional(),
  label: z.unknown().optional(),
  username: z.unknown().optional(),
  pin: z.unknown().optional(),
  sync: z.unknown().optional(),
});

export const changeBody = z.strictObject({ label: z.unknown().optional(), sync: z.unknown().optional() });

export const credentialsBody = z.strictObject({ username: z.unknown().optional(), pin: z.unknown().optional() });

const timestamp = z.iso.datetime();

const clockTime = z.string().regex(clockTimePattern);

const runKind = z.enum(runKinds);

const trackedAccount = z.object({
  id: z.string(),
  displayName: z.string(),
  iban: z.string(),
  kind: z.enum(accountKinds).nullable(),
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
  webSignIn: z.object({ confirmedAt: timestamp.nullable(), dueAt: timestamp.nullable(), status: z.enum(webSignInStatuses) }).nullable(),
  interrupted: z.boolean(),
  run: z.object({ kind: runKind, startedAt: timestamp }).nullable(),
  lastRun: z
    .object({
      kind: runKind,
      startedAt: timestamp,
      finishedAt: timestamp.nullable(),
      result: z.enum(runResults).nullable(),
      reason: z.string().nullable(),
    })
    .nullable(),
  accounts: z.array(trackedAccount),
  depots: z.array(trackedDepot),
  sync: z.object({ enabled: z.boolean(), time: clockTime }),
});

export const loginsResponse = z.object({ logins: z.array(loginResponse) });

export const recoverResponse = z.object({ result: z.enum(['recovered', 'notNeeded']) });
