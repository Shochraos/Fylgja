import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { ApiError, apiError } from './api-errors';
import { bankLoginsQueryKey } from './bank-logins';
import { dashboardQueryRoots } from './dashboard-reads';

// Importing a bank's CSV export into a tracked account. The chosen file lives
// only in the write's variables, which leave the mutation cache once no open
// dialog shows them (`gcTime: 0`); it is read and sent as standard base64 of
// its exact bytes, and never decoded here.

export type HistoryImport = InferResponseType<Api['api']['accounts'][':id']['import']['$post'], 200>;

export interface HistoryUpload {
  readonly accountId: string;
  readonly file: File;
}

/** The largest file the API takes (`importTooLarge` above it). */
export const importMaximumBytes = 2_097_152;

/** Bytes per `String.fromCharCode` call: small enough for any engine's argument limit. */
const chunkBytes = 0x8000;

/** `bytes` as standard base64, built chunk by chunk. */
function base64Of(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let start = 0; start < bytes.length; start += chunkBytes) {
    chunks.push(String.fromCharCode(...bytes.subarray(start, start + chunkBytes)));
  }
  return btoa(chunks.join(''));
}

/**
 * Sends the file to `POST /api/accounts/:id/import`; a file the API would refuse
 * for its size fails as `importTooLarge` without a request. On success the
 * dashboard's figures and the bank logins are read again before the write ends.
 */
export function useImportHistory() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: async ({ accountId, file }: HistoryUpload): Promise<HistoryImport> => {
      if (file.size > importMaximumBytes) throw new ApiError('importTooLarge');
      const data = base64Of(new Uint8Array(await file.arrayBuffer()));
      const response = await api.api.accounts[':id'].import.$post({ param: { id: accountId }, json: { file: data } });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: bankLoginsQueryKey }),
        ...dashboardQueryRoots.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ]);
    },
  });
}
