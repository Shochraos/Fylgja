import { type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type RegisteredRouter, useRouter } from '@tanstack/react-router';
import type { InferResponseType } from 'hono/client';
import { api } from './api';
import { apiError, type FailureReason, reasonOf } from './api-errors';

// The session as the browser sees it: the signed-in user, the public sign-in
// options and setup state, the sign-in, sign-out, registration, setup and
// password-change writes, and what any API call answering a session reason does.

export type Me = InferResponseType<typeof api.api.auth.me.$get, 200>;

export const meQueryKey = ['me'] as const;
const authOptionsQueryKey = ['auth-options'] as const;
const setupQueryKey = ['setup'] as const;

// Reads that hold nothing of the user: the sign-in page needs them right after the session ends.
const publicQueryKeys: ReadonlySet<unknown> = new Set([authOptionsQueryKey[0], setupQueryKey[0]]);

// Every write carries a JSON content type, because the API's write guard
// refuses anything else; hc adds it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

// The user this page was loaded for: its messages, running writes and cached reads belong to them. Shared by every
// visitor if a route read the user on the server, so each route that does is `ssr: false`.
let pageUserId: string | undefined;

/**
 * Reads the signed-in user. When it is someone other than the page was loaded for (another person signed in here or
 * in another tab), the page loads again, so nothing of the previous user stays.
 */
async function fetchMe(): Promise<Me | null> {
  const response = await api.api.auth.me.$get();
  // The session guard's 401 is not part of the route's inferred responses.
  const status: number = response.status;
  if (status === 401) return null;
  if (response.status !== 200) throw await apiError(response);
  const me = await response.json();
  if (pageUserId !== undefined && pageUserId !== me.user.id) {
    window.location.reload();
    // Never answers, so the old page shows nothing for the new user before it goes.
    return new Promise<never>(() => {});
  }
  pageUserId = me.user.id;
  return me;
}

/** The read of the signed-in user, for `useMe` and for route checks that run before render. */
export const meQuery = queryOptions({ queryKey: meQueryKey, queryFn: fetchMe });

/** The signed-in user; `null` when signed out. */
export function useMe() {
  return useQuery(meQuery);
}

/** Whether registration is open and which OIDC provider (if any) to offer. */
export function useAuthOptions() {
  return useQuery({
    queryKey: authOptionsQueryKey,
    queryFn: async () => {
      const response = await api.api.auth.options.$get();
      if (response.status !== 200) throw await apiError(response);
      return response.json();
    },
  });
}

/** Whether the first admin still has to be created. */
export function useSetupState({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: setupQueryKey,
    enabled,
    queryFn: async () => {
      const response = await api.api.setup.$get();
      if (response.status !== 200) throw await apiError(response);
      return response.json();
    },
  });
}

export interface SignInInput {
  readonly username: string;
  readonly password: string;
}

export interface NewUserInput extends SignInInput {
  readonly displayName: string;
}

export interface PasswordChangeInput {
  readonly current: string;
  readonly next: string;
}

/**
 * Starts a fresh session: no query cached under the previous one survives.
 * Mutations stay, so the caller's own `onSuccess` still runs.
 */
function useStartSession(): () => void {
  const queryClient = useQueryClient();
  return () => queryClient.removeQueries();
}

export function useSignIn() {
  const startSession = useStartSession();
  return useMutation({
    mutationFn: async (input: SignInInput) => {
      const response = await api.api.auth.login.$post({ json: { username: input.username, password: input.password } });
      if (response.status !== 200) throw await apiError(response);
    },
    onSuccess: startSession,
  });
}

export function useSetup() {
  const startSession = useStartSession();
  return useMutation({
    mutationFn: async (input: NewUserInput) => {
      const response = await api.api.setup.$post({ json: newUserBody(input) });
      if (response.status !== 201) throw await apiError(response);
    },
    onSuccess: startSession,
  });
}

export function useRegister() {
  const startSession = useStartSession();
  return useMutation({
    mutationFn: async (input: NewUserInput) => {
      const response = await api.api.auth.register.$post({ json: newUserBody(input) });
      if (response.status !== 201) throw await apiError(response);
    },
    onSuccess: startSession,
  });
}

function newUserBody(input: NewUserInput) {
  return { username: input.username, displayName: input.displayName, password: input.password };
}

/**
 * Changes the password. The change lifts a forced change, so the cached user
 * shows that at once (the form stays on screen until the page leaves, and the
 * app gate lets the user in); then the user is read again. The mutation keeps
 * the passwords as its variables, so it leaves the mutation cache as soon as no
 * form shows it (`gcTime: 0`).
 */
export function useChangePassword() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: async (input: PasswordChangeInput) => {
      const response = await api.api.auth.password.$post({ json: { current: input.current, next: input.next } });
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: () => {
      queryClient.setQueryData<Me | null>(meQueryKey, (me) => me && { ...me, user: { ...me.user, mustChangePassword: false } });
      void queryClient.invalidateQueries({ queryKey: meQueryKey });
    },
  });
}

/**
 * Drops everything cached under the ended session. Runs after the sign-in page
 * is shown, so no signed-in screen reads again; the public reads that page has
 * just started stay, because a removed query never delivers its answer.
 */
function dropSessionData(queryClient: QueryClient): void {
  queryClient.removeQueries({ predicate: ({ queryKey }) => !publicQueryKeys.has(queryKey[0]) });
  queryClient.getMutationCache().clear();
}

/** Signs out, then shows the sign-in page and drops the signed-in data. */
export function useSignOut() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: async () => {
      const response = await api.api.auth.logout.$post(undefined, jsonHeaders);
      // A session that already ended (401) is as good as signed out.
      const status: number = response.status;
      if (status !== 204 && status !== 401) throw await apiError(response);
    },
    onSuccess: async () => {
      await router.navigate({ to: '/sign-in' });
      dropSessionData(queryClient);
    },
  });
}

/** Search params of the sign-in page that bring the user back to `href`. */
export function signInSearch(href: string): { redirect?: string } {
  return href === '/' ? {} : { redirect: href };
}

export interface SessionContext {
  readonly queryClient: QueryClient;
  readonly router: RegisteredRouter;
}

/**
 * What any API call answering a session reason does: `signInRequired` (the
 * session ended) opens the sign-in page and drops the signed-in data, which brings the
 * user back afterwards; `passwordChangeRequired` opens the password change.
 * Neither navigates when the user is already on that page, so there is no loop.
 * `adminRequired` (the admin rights ended) reads the user again and then checks
 * the current routes again, so an admin page turns into the not-found page.
 */
export function handleSessionReason(reason: FailureReason, { queryClient, router }: SessionContext): void {
  // The page the user is on; `location` would already be a pending navigation's target.
  const { pathname, href } = router.state.resolvedLocation ?? router.state.location;
  if (reason === 'signInRequired' && pathname !== '/sign-in') {
    void router.navigate({ to: '/sign-in', search: signInSearch(href) }).then(() => dropSessionData(queryClient));
  } else if (reason === 'passwordChangeRequired' && pathname !== '/change-password') {
    void router.navigate({ to: '/change-password' });
  } else if (reason === 'adminRequired') {
    void queryClient.refetchQueries({ queryKey: meQueryKey }).then(() => router.invalidate());
  }
}

/** Whether `reason` is one `handleSessionReason` acts on: the work on the page cannot go on. */
export function isSessionReason(reason: FailureReason): boolean {
  return reason === 'signInRequired' || reason === 'passwordChangeRequired';
}

/** Runs `handleSessionReason` for every failed query and mutation; returns the unsubscribe. */
export function watchSessionReasons(context: SessionContext): () => void {
  const onError = (error: unknown) => handleSessionReason(reasonOf(error), context);
  const stopQueries = context.queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'error') onError(event.action.error);
  });
  const stopMutations = context.queryClient.getMutationCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'error') onError(event.action.error);
  });
  return () => {
    stopQueries();
    stopMutations();
  };
}
