import { useTheme } from 'next-themes';
import { useEffect } from 'react';
import { applyScheme } from '@/lib/apply-scheme';
import { useMe } from '@/lib/session';

/** Keeps the page's theme and colour scheme in line with the signed-in account's preferences. */
export function AppearanceSync() {
  const preferences = useMe().data?.preferences;
  const { setTheme } = useTheme();
  const theme = preferences?.theme;
  const scheme = preferences?.colourScheme;

  useEffect(() => {
    if (theme !== undefined) setTheme(theme);
  }, [theme, setTheme]);

  useEffect(() => {
    if (scheme !== undefined) applyScheme(scheme);
  }, [scheme]);

  return null;
}
