import { MoonIcon, SunIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import { Button } from '@/components/ui/button';
import { usePreferenceChange } from '@/lib/preference-change';

/**
 * The header's light/dark switch. It saves the opposite of what the page shows,
 * also when the account follows the device; a failed save goes back.
 */
export function ThemeToggle() {
  const { resolvedTheme } = useTheme();
  const { change } = usePreferenceChange();
  const next = resolvedTheme === 'dark' ? 'light' : 'dark';
  const Icon = next === 'dark' ? MoonIcon : SunIcon;

  return (
    <Button type="button" variant="ghost" size="icon" aria-label={`Switch to ${next} theme`} onClick={() => change({ theme: next })}>
      <Icon aria-hidden="true" strokeWidth={1.75} />
    </Button>
  );
}
