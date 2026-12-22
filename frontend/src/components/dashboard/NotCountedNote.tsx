import type { Overview } from '@/lib/dashboard-reads';
import { useLocale } from '@/lib/locale';
import { itemNames } from '@/lib/net-worth-figures';

interface NotCountedNoteProps {
  readonly overview: Overview;
  /** The items a net worth leaves out, because they have no balance yet. */
  readonly missing: Parameters<typeof itemNames>[1];
}

/** Names the items a net worth leaves out; nothing while it counts them all. */
export function NotCountedNote({ overview, missing }: NotCountedNoteProps) {
  const locale = useLocale();
  const names = itemNames(overview, missing);
  if (names.length === 0) return null;
  return (
    <p className="text-sm text-muted-foreground">
      Not counted: {new Intl.ListFormat(locale, { type: 'conjunction' }).format(names)}, no balance yet.
    </p>
  );
}
