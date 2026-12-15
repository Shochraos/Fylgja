import { useMutation } from '@tanstack/react-query';
import { type FailureReason, reasonOf } from './api-errors';
import { messageFor } from './auth-messages';
import { type FormPreferences, usePreferenceSave } from './preference-change';
import { useDisplayNameSave } from './profile';

// What "Save profile" sends: only the changed parts, the name first
// (`PATCH /api/profile`), then language and week start (`PATCH /api/preferences`).
// The two calls are not one transaction: when one fails, the other part stays
// saved and the message names the part that was not.

export interface ProfileValues extends FormPreferences {
  readonly displayName: string;
}

/** The changed parts of the profile; the name already trimmed. */
export type ProfileChange = Partial<ProfileValues>;

export type ProfilePart = keyof ProfileValues;

export interface ProfileSaveResult {
  readonly saved: readonly ProfilePart[];
  readonly unsaved: readonly ProfilePart[];
  /** Why the first unsaved part failed; `null` when everything was saved. */
  readonly reason: FailureReason | null;
}

const displayNameMaximum = 100;

/** The server's rule for a display name: 1 to 100 characters after trimming. */
export function isDisplayName(trimmed: string): boolean {
  const length = [...trimmed].length;
  return length >= 1 && length <= displayNameMaximum;
}

/** The parts of `values` that differ from `saved`, the name compared after trimming. */
export function profileChange(values: ProfileValues, saved: ProfileValues): ProfileChange {
  const displayName = values.displayName.trim();
  return {
    ...(displayName === saved.displayName ? {} : { displayName }),
    ...(values.locale === saved.locale ? {} : { locale: values.locale }),
    ...(values.weekStart === saved.weekStart ? {} : { weekStart: values.weekStart }),
  };
}

const partNames: Readonly<Record<ProfilePart, string>> = {
  displayName: 'your name',
  locale: 'language',
  weekStart: 'week start',
};

/** `"Language and week start were not saved. <reason>"`. */
export function unsavedMessage({ unsaved, reason }: ProfileSaveResult): string {
  const parts = new Intl.ListFormat('en', { type: 'conjunction' }).format(unsaved.map((part) => partNames[part]));
  const sentence = `${parts.charAt(0).toUpperCase()}${parts.slice(1)} ${unsaved.length > 1 ? 'were' : 'was'} not saved.`;
  return `${sentence} ${messageFor(reason ?? 'unknown')}`;
}

/** Sends a profile change part by part; resolves with what was and was not saved, never rejects. */
export function useProfileSave() {
  const nameSave = useDisplayNameSave();
  const preferenceSave = usePreferenceSave();
  return useMutation<ProfileSaveResult, never, ProfileChange>({
    mutationFn: async ({ displayName, ...preferences }) => {
      const saved: ProfilePart[] = [];
      const unsaved: ProfilePart[] = [];
      let reason: FailureReason | null = null;
      const send = async (parts: readonly ProfilePart[], write: () => Promise<unknown>) => {
        try {
          await write();
          saved.push(...parts);
        } catch (error) {
          unsaved.push(...parts);
          reason ??= reasonOf(error);
        }
      };
      if (displayName !== undefined) await send(['displayName'], () => nameSave.mutateAsync(displayName));
      const preferenceParts = Object.keys(preferences) as (keyof FormPreferences)[];
      if (preferenceParts.length > 0) await send(preferenceParts, () => preferenceSave.mutateAsync(preferences));
      return { saved, unsaved, reason };
    },
  });
}
