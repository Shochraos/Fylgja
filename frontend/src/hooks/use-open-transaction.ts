import { useState } from 'react';
import type { TransactionEntry } from '@/lib/category-reads';
import type { Assignment } from '@/lib/category-writes';
import type { GoalTag } from '@/lib/goal-writes';
import { entryKey } from '@/lib/transaction-entry';

// The transaction whose details are open. While the list holds it, the list's
// entry counts. After it has left, as a sorted booking leaves the No category
// filter, the last one stays with every choice saved since. A pending entry has no
// ID, only a place that the next sync can give to another one, so it stays as it
// was opened.

interface Opened {
  /** The entry with the choices saved since the list last changed it. */
  readonly entry: TransactionEntry;
  /** The list's entry that `entry` comes from. */
  readonly listed: TransactionEntry;
}

/** `entries` are the listed ones; `undefined` while the list waits for its rows. */
export function useOpenTransaction(entries: readonly TransactionEntry[] | undefined) {
  const [opened, setOpened] = useState<Opened | null>(null);
  // Apart from the entry, which the dialog still shows while it fades out.
  const [open, setOpen] = useState(false);
  const key = opened?.entry.kind === 'booked' ? entryKey(opened.entry) : null;
  const listed = key === null ? undefined : entries?.find((entry) => entryKey(entry) === key);
  if (listed !== undefined && listed !== opened?.listed) setOpened({ entry: listed, listed });

  const change = (bookings: readonly string[], choice: (entry: TransactionEntry & { readonly kind: 'booked' }) => TransactionEntry) =>
    setOpened((current) =>
      current?.entry.kind === 'booked' && bookings.includes(current.entry.id) ? { ...current, entry: choice(current.entry) } : current,
    );

  return {
    /** The transaction to show; `null` until one was opened. */
    entry: listed ?? opened?.entry ?? null,
    open,
    show: (entry: TransactionEntry) => {
      setOpened({ entry, listed: entry });
      setOpen(true);
    },
    setOpen,
    /** Takes over saved categories, an Undo's included. */
    onAssigned: (saved: readonly Assignment[]) => {
      for (const { bookings, categoryId, source } of saved)
        change(bookings, (entry) => ({ ...entry, categoryId, categorySource: categoryId === null ? null : (source ?? 'user') }));
    },
    /** Takes over a saved goal. */
    onTagged: ({ bookings, goalId }: GoalTag) =>
      change(bookings, (entry) => ({ ...entry, goal: goalId === null ? null : { id: goalId, source: 'user' } })),
  };
}
