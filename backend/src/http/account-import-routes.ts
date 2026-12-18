import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { importHistory } from '../imports/history-import';
import { decodeUpload } from '../imports/import-upload';
import { importBody, importBodyBytes, importResponse } from './account-import-schemas';
import type { ApiEnv } from './api-env';
import { fail } from './api-failure';
import type { AppContext } from './app-context';
import { notFoundParam } from './item-param';
import { jsonBody, limitedJsonObject } from './json-body';
import { requiredJsonBody } from './openapi-requests';
import { describedJson, failureResponses } from './openapi-responses';
import { itemIdParam } from './read-query';
import { sessionGuard, signedInFailures } from './session-guard';
import { writeFailures, writeGuards } from './write-guards';

const importFailures = [
  ...writeFailures,
  ...signedInFailures,
  'notFound',
  'runInProgress',
  'syncRunning',
  'importFormatUnsupported',
  'importUnreadable',
  'importAccountMismatch',
  'importCurrencyMismatch',
  'importTooLarge',
  'importGap',
  'importBalanceMismatch',
  'importFailed',
] as const;

export function createAccountImportRoutes(context: AppContext) {
  const writes = writeGuards(context.settings.publicUrl, importBodyBytes);
  const signedIn = sessionGuard(context);
  const accountId = notFoundParam(itemIdParam);
  return new Hono<ApiEnv>().post(
    '/:id/import',
    describeRoute({
      summary:
        "Import your bank's export file of an account your bank login syncs, as standard base64 of at most 2 MiB: its first read, or the days before its covered ones",
      requestBody: requiredJsonBody,
      responses: { 200: describedJson('What the import stored', importResponse), ...failureResponses(...importFailures) },
    }),
    writes,
    signedIn,
    limitedJsonObject(importBodyBytes),
    jsonBody(importBody),
    accountId,
    async (c) => {
      const upload = decodeUpload(c.req.valid('json').file);
      if (upload.kind === 'refused') return fail(c, upload.reason);
      const outcome = await importHistory(context, c.var.user.id, c.req.valid('param').id, upload.bytes);
      if (outcome.kind === 'refused') return fail(c, outcome.reason);
      const { added, skipped, from, to } = outcome;
      return c.json({ added, skipped, from, to }, 200);
    },
  );
}
