import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { apiError, reasonOf } from './api-errors';
import { bankLoginsQueryKey } from './bank-logins';
import type { BankLogin } from './sync-state';

// The writes on the signed-in user's bank logins and how each answer reaches
// the cached list: an answer that carries the login replaces it in place, one
// without a body reads the list again. The username and PIN live only in the
// variables of the create and credential saves, which leave the mutation
// cache as soon as no dialog shows them (`gcTime: 0`).

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

export interface AutomaticSync {
  readonly enabled: boolean;
  /** `HH:MM`, Europe/Berlin wall time. */
  readonly time: string;
}

export interface NewBankLogin {
  readonly label: string;
  readonly username: string;
  readonly pin: string;
  readonly sync: AutomaticSync;
}

export interface BankCredentials {
  readonly loginId: string;
  readonly username: string;
  readonly pin: string;
}

export type BankLoginChange =
  | { readonly loginId: string; readonly label: string }
  | { readonly loginId: string; readonly sync: Partial<AutomaticSync> };

/**
 * Shows `login` as the server answered it. A list read still in flight was
 * answered before this write and would put the old login back, so it is
 * cancelled first; the 2 s poll reads again on its next turn.
 */
async function showLogin(queryClient: QueryClient, login: BankLogin): Promise<void> {
  await queryClient.cancelQueries({ queryKey: bankLoginsQueryKey });
  queryClient.setQueryData<BankLogin[]>(bankLoginsQueryKey, (logins) => {
    if (logins === undefined) return undefined;
    return logins.some(({ id }) => id === login.id)
      ? logins.map((cached) => (cached.id === login.id ? login : cached))
      : [...logins, login];
  });
}

/**
 * Reads the list again after a write whose answer does not carry the login. The
 * new read replaces one in flight; the write does not wait for it.
 */
function readAgain(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: bankLoginsQueryKey });
}

/** Adds an ING login with its username, PIN and automatic sync; answers the new login. */
export function useCreateBankLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: async ({ label, username, pin, sync }: NewBankLogin) => {
      const response = await api.api['bank-logins'].$post({ json: { bank: 'ing', label, username, pin, sync } });
      if (response.status !== 201) throw await apiError(response);
      return await response.json();
    },
    onSuccess: (login) => showLogin(queryClient, login),
  });
}

/** Replaces a login's username and PIN; this also lifts an authentication halt. */
export function useSaveBankCredentials() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: async ({ loginId, username, pin }: BankCredentials) => {
      const response = await api.api['bank-logins'][':id'].credentials.$put({ param: { id: loginId }, json: { username, pin } });
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => readAgain(queryClient),
  });
}

/** Renames a login or changes its automatic sync. */
export function useChangeBankLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ loginId, ...change }: BankLoginChange) => {
      const response = await api.api['bank-logins'][':id'].$patch({ param: { id: loginId }, json: change });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
    onSuccess: (login) => showLogin(queryClient, login),
  });
}

/** Deletes a login with its credentials, depots and the accounts only this user owns. */
export function useRemoveBankLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (loginId: string) => {
      const response = await api.api['bank-logins'][':id'].$delete({ param: { id: loginId } }, jsonHeaders);
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: async (_answer, loginId) => {
      await queryClient.cancelQueries({ queryKey: bankLoginsQueryKey });
      queryClient.setQueryData<BankLogin[]>(bankLoginsQueryKey, (logins) => logins?.filter(({ id }) => id !== loginId));
    },
  });
}

type RunKind = 'sync' | 'listing';

/** Starts a run of the login; answers the login with its run. */
async function startRun(kind: RunKind, loginId: string) {
  const route = api.api['bank-logins'][':id'];
  const start = kind === 'sync' ? route.sync : route.listing;
  const response = await start.$post({ param: { id: loginId } }, jsonHeaders);
  if (response.status !== 202) throw await apiError(response);
  return await response.json();
}

/**
 * After starts failed: a run the list does not show yet (another tab, the
 * scheduled sync) reads the list, so the row shows it and the poll runs until
 * it ends.
 */
function afterFailedStarts(queryClient: QueryClient, errors: readonly unknown[]): void {
  if (errors.some((error) => reasonOf(error) === 'runInProgress')) readAgain(queryClient);
}

function useStartRun(kind: RunKind) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (loginId: string) => startRun(kind, loginId),
    onSuccess: (login) => showLogin(queryClient, login),
    onError: (error) => afterFailedStarts(queryClient, [error]),
  });
}

/** Sync now: reads every tracked account and depot of the login. */
export function useSyncNow() {
  return useStartRun('sync');
}

/**
 * Sync now for several logins at once: one write that stays busy until every
 * start has answered. Each started login shows as the server answered it; any
 * start refused for a running run reads the list again; the first failure is
 * the write's failure.
 */
export function useSyncLogins() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (loginIds: readonly string[]) => {
      const starts = await Promise.allSettled(loginIds.map((loginId) => startRun('sync', loginId)));
      await Promise.all(starts.flatMap((start) => (start.status === 'fulfilled' ? [showLogin(queryClient, start.value)] : [])));
      const failures = starts.flatMap((start) => (start.status === 'rejected' ? [start.reason as unknown] : []));
      afterFailedStarts(queryClient, failures);
      if (failures.length > 0) throw failures[0];
    },
  });
}

/** Starts a listing of what the bank offers for the login; the list polls until it ends. */
export function useStartListing() {
  return useStartRun('listing');
}

/** Done: the holder signed in to online banking; restarts the 90 days and lifts a halt. */
export function useConfirmWebSignIn() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (loginId: string) => {
      const response = await api.api['bank-logins'][':id']['web-sign-in'].$post({ param: { id: loginId } }, jsonHeaders);
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
    onSuccess: (login) => showLogin(queryClient, login),
  });
}

/** Closes an interrupted run; after `recovered` the login is halted until Done or a credential save. */
export function useRecoverBankLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (loginId: string) => {
      const response = await api.api['bank-logins'][':id'].recover.$post({ param: { id: loginId } }, jsonHeaders);
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).result;
    },
    onSuccess: () => readAgain(queryClient),
  });
}
