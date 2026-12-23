import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { api } from './api';
import { apiError } from './api-errors';

// The instance settings an admin reads and changes: the FinTS product ID,
// registration, the forecast model and the OIDC provider. A change names only the parts it saves;
// the server keeps the rest. A client secret lives only in the variables of the
// save, which leave the mutation cache as soon as no form shows them (`gcTime: 0`).

export type AdminSettings = InferResponseType<typeof api.api.admin.settings.$get, 200>;

export const adminSettingsQueryKey = ['admin-settings'] as const;

export interface OidcInput {
  readonly issuer: string;
  readonly clientId: string;
  /** Left out to keep the saved secret. */
  readonly clientSecret?: string;
  readonly label: string;
}

export interface SettingsChange {
  readonly registrationOpen?: boolean;
  readonly productId?: string;
  readonly forecastModel?: boolean;
  /** `null` turns OIDC off. */
  readonly oidc?: OidcInput | null;
}

/** The instance settings; `enabled: false` (for anyone who is not an admin) sends no request. */
export function useAdminSettings({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: adminSettingsQueryKey,
    enabled,
    queryFn: async () => {
      const response = await api.api.admin.settings.$get();
      if (response.status !== 200) throw await apiError(response);
      return response.json();
    },
  });
}

/**
 * Saves one part of the settings, then reads them again. The save stays
 * pending until that read has answered, so a form or switch that shows the
 * saved value never falls back to the old one in between.
 */
export function useSaveAdminSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: async (change: SettingsChange) => {
      const response = await api.api.admin.settings.$put({ json: change });
      if (response.status !== 204) throw await apiError(response);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: adminSettingsQueryKey }),
  });
}
