import { useMe } from './session';

/** The signed-in user's locale for numbers and dates; `en` until the user is known. */
export function useLocale(): string {
  return useMe().data?.preferences.locale ?? 'en';
}
