import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { apiError, type FailureReason, reasonOf } from './api-errors';
import { cashBalanceQueryKey, dashboardQueryRoots, forecastQueryKey, netWorthHistoryQueryKey, overviewQueryKey } from './dashboard-reads';
import { isSessionReason } from './session';

// The signed-in user's manual banks and manual accounts, and every write on
// them. Manual writes answer 204 without a body, so each write reads the list
// again and stays busy until it arrives: its dialog closes on the updated row.

export type ManualListing = InferResponseType<Api['api']['manual-accounts']['$get'], 200>;
export type ManualBank = ManualListing['banks'][number];
export type ManualAccount = ManualListing['accounts'][number];

export const manualAccountsQueryKey = ['manual-accounts'] as const;

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

export function useManualAccounts() {
  return useQuery({
    queryKey: manualAccountsQueryKey,
    queryFn: async () => {
      const response = await api.api['manual-accounts'].$get();
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
  });
}

/**
 * Reads the list again, and every figure read: a name, a kind (its net-worth bucket) or a deleted item changes
 * the overview, the history, the cash series and the forecast.
 */
async function readAgain(queryClient: QueryClient): Promise<void> {
  await Promise.all([manualAccountsQueryKey, ...dashboardQueryRoots].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

export interface NewManualAccount {
  readonly displayName: string;
  readonly kind: ManualAccount['kind'];
  readonly currency: string;
}

async function createAccount(bankId: string | null, account: NewManualAccount): Promise<void> {
  const response = await api.api['manual-accounts'].$post({ json: { bankId, ...account } });
  if (response.status !== 201) throw await apiError(response);
}

export interface NewManualBank {
  /** The bank an earlier, partly failed submit already added; absent adds the bank first. */
  readonly bankId?: string | undefined;
  readonly name: string;
  readonly accounts: readonly NewManualAccount[];
}

export interface AccountFailure {
  /** The position of the account in `accounts`. */
  readonly index: number;
  readonly reason: FailureReason;
}

export interface AddedManualBank {
  readonly bankId: string;
  readonly failed: readonly AccountFailure[];
}

/**
 * Adds a manual bank and then its accounts one by one. Several calls, not one
 * transaction (ruling 8): an account that fails does not undo the bank or stop
 * the accounts after it, and the answer names every account that failed.
 */
export function useAddManualBank() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ bankId, name, accounts }: NewManualBank): Promise<AddedManualBank> => {
      let id = bankId;
      if (id === undefined) {
        const response = await api.api['manual-banks'].$post({ json: { name } });
        if (response.status !== 201) throw await apiError(response);
        id = (await response.json()).id;
      }
      const failed: AccountFailure[] = [];
      for (const [index, account] of accounts.entries()) {
        try {
          await createAccount(id, account);
        } catch (error) {
          const reason = reasonOf(error);
          // The session ended: no later account can be added, and the session handler takes over.
          if (isSessionReason(reason)) throw error;
          failed.push({ index, reason });
        }
      }
      return { bankId: id, failed };
    },
    onSettled: () => readAgain(queryClient),
  });
}

/** Adds one account under a manual bank, or under none. */
export function useAddManualAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ bankId, account }: { readonly bankId: string | null; readonly account: NewManualAccount }) =>
      createAccount(bankId, account),
    onSuccess: () => readAgain(queryClient),
  });
}

export function useRenameManualBank() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ bankId, name }: { readonly bankId: string; readonly name: string }) => {
      const response = await api.api['manual-banks'][':id'].$patch({ param: { id: bankId }, json: { name } });
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => readAgain(queryClient),
  });
}

export interface ManualAccountChange {
  readonly accountId: string;
  readonly displayName?: string;
  readonly kind?: ManualAccount['kind'];
}

/** Renames a manual account or sets its kind; only the fields given change. */
export function useChangeManualAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ accountId, ...change }: ManualAccountChange) => {
      const response = await api.api['manual-accounts'][':id'].$patch({ param: { id: accountId }, json: change });
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => readAgain(queryClient),
  });
}

/** Deletes a manual bank with its accounts and their entries. */
export function useDeleteManualBank() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (bankId: string) => {
      const response = await api.api['manual-banks'][':id'].$delete({ param: { id: bankId } }, jsonHeaders);
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => readAgain(queryClient),
  });
}

/** Deletes a manual account with its entries. */
export function useDeleteManualAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (accountId: string) => {
      const response = await api.api['manual-accounts'][':id'].$delete({ param: { id: accountId } }, jsonHeaders);
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => readAgain(queryClient),
  });
}

export interface BalanceEntry {
  readonly accountId: string;
  /** Minor units, canonical: no leading zeros, no `-0`. */
  readonly amountMinor: string;
  /** Only for securities. */
  readonly paidInMinor?: string;
}

export interface BalanceSave {
  /** The manual bank whose accounts these are; `null` for accounts under no bank. */
  readonly bankId: string | null;
  readonly day: string;
  readonly entries: readonly BalanceEntry[];
}

export interface BalanceFailure {
  readonly accountId: string;
  readonly reason: FailureReason;
}

async function saveEntry(day: string, { accountId, ...figures }: BalanceEntry): Promise<void> {
  const response = await api.api['manual-accounts'][':id'].entries[':day'].$put({ param: { id: accountId, day }, json: figures });
  if (response.status !== 204) throw await apiError(response);
}

/** Reads the balance figures again: the totals, the net-worth history, the cash balance and the forecast, which starts from the net worth. */
async function readFiguresAgain(queryClient: QueryClient): Promise<void> {
  const figures = [overviewQueryKey, netWorthHistoryQueryKey, cashBalanceQueryKey, forecastQueryKey];
  await Promise.all(figures.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

/**
 * Saves one day's balances. A bank's accounts go in one request, all or
 * nothing; a refusal throws. Accounts under no bank have no such request and
 * save one by one; the answer names every account that failed. The list and
 * the dashboard's figures are read again after it.
 */
export function useSaveBalances() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ bankId, day, entries }: BalanceSave): Promise<readonly BalanceFailure[]> => {
      if (bankId !== null) {
        const response = await api.api['manual-banks'][':id'].balances.$put({
          param: { id: bankId },
          json: { day, entries: [...entries] },
        });
        if (response.status !== 204) throw await apiError(response);
        return [];
      }
      const failed: BalanceFailure[] = [];
      for (const entry of entries) {
        try {
          await saveEntry(day, entry);
        } catch (error) {
          const reason = reasonOf(error);
          // The session ended: no later balance can be saved, and the session handler takes over.
          if (isSessionReason(reason)) throw error;
          failed.push({ accountId: entry.accountId, reason });
        }
      }
      return failed;
    },
    onSettled: () => Promise.all([readAgain(queryClient), readFiguresAgain(queryClient)]),
  });
}
