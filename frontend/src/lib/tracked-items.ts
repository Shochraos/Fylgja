import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import type { TrackedKind } from './account-kinds';
import { api } from './api';
import { apiError } from './api-errors';
import { bankListingQueryKey } from './bank-listing';
import { bankLoginsQueryKey } from './bank-logins';
import { dashboardQueryRoots } from './dashboard-reads';

// Tracking an entry of a bank login's listing and stopping it. Each write
// stays busy until the listing, the logins and the dashboard's figures are
// read again, so the checkbox and the row or group behind the dialog change
// together. Reads no page shows only turn stale.

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

async function readAgain(queryClient: QueryClient, loginId: string): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: bankListingQueryKey(loginId) }),
    queryClient.invalidateQueries({ queryKey: bankLoginsQueryKey }),
    ...dashboardQueryRoots.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  ]);
}

export type TrackChoice =
  | {
      readonly loginId: string;
      readonly entryKind: 'account';
      readonly iban: string;
      readonly displayName: string;
      /** Only where the bank gave no kind. */
      readonly kind?: TrackedKind;
    }
  | { readonly loginId: string; readonly entryKind: 'depot'; readonly depotNumber: string; readonly displayName: string };

async function track(choice: TrackChoice): Promise<void> {
  const route = api.api['bank-logins'][':id'];
  const response =
    choice.entryKind === 'account'
      ? await route.accounts.$post({
          param: { id: choice.loginId },
          json: { iban: choice.iban, displayName: choice.displayName, ...(choice.kind === undefined ? {} : { kind: choice.kind }) },
        })
      : await route.depots.$post({
          param: { id: choice.loginId },
          json: { depotNumber: choice.depotNumber, displayName: choice.displayName },
        });
  if (response.status !== 201) throw await apiError(response);
}

/** Tracks an account or a depot of the login's last listing. */
export function useTrackEntry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: track,
    onSuccess: (_answer, { loginId }) => readAgain(queryClient, loginId),
  });
}

export interface Untrack {
  readonly loginId: string;
  readonly itemKind: 'account' | 'depot';
  readonly itemId: string;
}

/**
 * Stops tracking: an account goes for this user, and with its history when no
 * one else owns it; a depot goes with its snapshots.
 */
export function useUntrackItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ itemKind, itemId }: Untrack) => {
      const response =
        itemKind === 'account'
          ? await api.api.accounts[':id'].$delete({ param: { id: itemId } }, jsonHeaders)
          : await api.api.depots[':id'].$delete({ param: { id: itemId } }, jsonHeaders);
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: (_answer, { loginId }) => readAgain(queryClient, loginId),
  });
}
