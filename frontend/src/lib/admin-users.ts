import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import type { InferResponseType } from 'hono/client';
import { api } from './api';
import { apiError } from './api-errors';
import { type Me, meQueryKey } from './session';

// The user administration: the list of every user and the admin actions on one
// of them. A temporary password lives only in the answer of the reset, which
// leaves the mutation cache as soon as no dialog shows it (`gcTime: 0`).

export type AdminUser = InferResponseType<typeof api.api.admin.users.$get, 200>['users'][number];

export const adminUsersQueryKey = ['admin-users'] as const;

// The API's write guard refuses a write without a JSON content type; hc adds
// it itself only when a call has a `json` body.
const jsonHeaders = { headers: { 'Content-Type': 'application/json' } };

export type UserAction = 'grantAdmin' | 'revokeAdmin' | 'disable' | 'enable' | 'delete';

export interface UserActionInput {
  readonly action: UserAction;
  readonly userId: string;
}

export function useAdminUsers() {
  return useQuery({
    queryKey: adminUsersQueryKey,
    queryFn: async () => {
      const response = await api.api.admin.users.$get();
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).users;
    },
  });
}

function sendAction({ action, userId }: UserActionInput) {
  const user = api.api.admin.users[':id'];
  const param = { id: userId };
  switch (action) {
    case 'grantAdmin':
    case 'revokeAdmin':
      return user.admin.$post({ param, json: { admin: action === 'grantAdmin' } });
    case 'disable':
      return user.disable.$post({ param }, jsonHeaders);
    case 'enable':
      return user.enable.$post({ param }, jsonHeaders);
    case 'delete':
      return user.$delete({ param }, jsonHeaders);
  }
}

/**
 * Grants or revokes admin rights, disables, enables or deletes a user; then
 * reads the list again, also after a failure, because a refused deletion can
 * leave the user disabled. An admin who removed their own rights can no longer
 * read it: they go to the dashboard, and the user is read again so the
 * Administration entry leaves the menu.
 */
export function useUserAction() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: async (input: UserActionInput) => {
      const response = await sendAction(input);
      if (response.status !== 204) throw await apiError(response);
    },
    onSuccess: async (_, { action, userId }) => {
      const self = queryClient.getQueryData<Me | null>(meQueryKey)?.user.id;
      if (action === 'revokeAdmin' && userId === self) {
        await router.navigate({ to: '/' });
        await queryClient.refetchQueries({ queryKey: meQueryKey });
        return;
      }
      await queryClient.invalidateQueries({ queryKey: adminUsersQueryKey });
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: adminUsersQueryKey }),
  });
}

/**
 * Resets a user's password; answers the temporary password, shown once. The
 * list is read again, because a user who had no password now has one.
 */
export function useResetPassword() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: async (userId: string) => {
      const response = await api.api.admin.users[':id']['password-reset'].$post({ param: { id: userId } }, jsonHeaders);
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).temporaryPassword;
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: adminUsersQueryKey }),
  });
}
