import { useRef, useState } from 'react';
import { reasonOf } from './api-errors';
import { messageFor } from './auth-messages';
import { freeHue } from './category-colours';
import type { Category } from './category-reads';
import { type Assignment, type AssignmentOutcome, useAssignCategory, useCreateCategory } from './category-writes';
import { isSessionReason } from './session';
import { showToast } from './toast';

// Assignments on the Categories page and their undo: each assignment shows a
// toast ("Moved to Groceries", "3 moved to Transfer", "Category removed")
// whose Undo puts every saved row back into its previous category, with one
// request per previous value, Uncategorized included (spec, Transactions
// card). A later assignment replaces the toast and its Undo (ruling 14), and
// the toast of an earlier one that answers late is dropped. Undo hands the
// focus to the caller with the restored rows, since the closing toast takes it
// along. Creating from the search text adds the category in the hue furthest
// from the own categories' hues (`freeHue`), then assigns it.

/** A booked row as it was before the assignment. */
export interface AssignedRow {
  readonly id: string;
  readonly categoryId: string | null;
}

/** Where rows go: a category, or `null` for Uncategorized. */
export type AssignTarget = Pick<Category, 'id' | 'name'> | null;

/**
 * The undo of moving `rows` to `targetId`: one assignment per previous category, in the order the rows
 * first name it. Only rows in `saved` moved; rows that were already in the target need nothing.
 */
export function undoAssignments(rows: readonly AssignedRow[], targetId: string | null, saved: ReadonlySet<string>): Assignment[] {
  const groups = new Map<string | null, string[]>();
  for (const row of rows) {
    if (!saved.has(row.id) || row.categoryId === targetId) continue;
    const group = groups.get(row.categoryId);
    if (group === undefined) groups.set(row.categoryId, [row.id]);
    else group.push(row.id);
  }
  return [...groups].map(([categoryId, bookings]) => ({ bookings, categoryId }));
}

/** The toast after `count` rows moved to `target`. */
export function movedText(count: number, target: AssignTarget): string {
  if (target === null) return 'Category removed';
  return count === 1 ? `Moved to ${target.name}` : `${count} moved to ${target.name}`;
}

/** The toast after some or all of `total` bookings failed to move. */
export function failedText(outcome: Pick<AssignmentOutcome, 'saved' | 'error'>, total: number): string {
  const message = messageFor(outcome.error?.reason ?? 'unknown');
  return outcome.saved === 0 ? `Nothing was moved. ${message}` : `${outcome.saved} of ${total} moved. ${message}`;
}

const bookingsIn = (groups: readonly Assignment[]) => groups.reduce((sum, group) => sum + group.bookings.length, 0);

/**
 * Assigns, creates and undoes with toasts; `busy` while any of them runs. `returnFocus` gets the rows an
 * Undo restores, in the order they were assigned, once its toast has closed.
 */
export function useCategoryAssignment(categories: readonly Category[], returnFocus: (bookings: readonly string[]) => void) {
  const assignment = useAssignCategory();
  const creation = useCreateCategory();
  const latest = useRef(0);
  const [running, setRunning] = useState(0);

  async function tracked<T>(work: () => Promise<T>): Promise<T> {
    setRunning((count) => count + 1);
    try {
      return await work();
    } finally {
      setRunning((count) => count - 1);
    }
  }

  /** The outcome, or `null` when a session-ending reason handed over to the session handling. */
  async function save(groups: readonly Assignment[]): Promise<AssignmentOutcome | null> {
    try {
      return await assignment.mutateAsync(groups);
    } catch {
      return null;
    }
  }

  async function undo(groups: readonly Assignment[]): Promise<void> {
    const ticket = ++latest.current;
    const outcome = await tracked(() => save(groups));
    if (outcome === null || outcome.failed === 0 || ticket !== latest.current) return;
    showToast({ title: failedText(outcome, bookingsIn(groups)), tone: 'failure' });
  }

  async function moveNow(rows: readonly AssignedRow[], target: AssignTarget, ticket: number): Promise<AssignmentOutcome | null> {
    const outcome = await save([{ bookings: rows.map(({ id }) => id), categoryId: target?.id ?? null }]);
    if (outcome === null || ticket !== latest.current) return outcome;
    const back = undoAssignments(rows, target?.id ?? null, new Set(outcome.savedBookings));
    const restored = new Set(back.flatMap(({ bookings }) => bookings));
    const restoredRows = rows.flatMap(({ id }) => (restored.has(id) ? [id] : []));
    const action =
      back.length === 0 ? {} : { action: { label: 'Undo', onAction: () => void undo(back), returnFocus: () => returnFocus(restoredRows) } };
    if (outcome.failed === 0) showToast({ title: movedText(rows.length, target), tone: 'success', ...action });
    else showToast({ title: failedText(outcome, rows.length), tone: 'failure', ...action });
    return outcome;
  }

  /** Moves `rows` to `target`; the outcome, or `null` when the session ended. */
  function move(rows: readonly AssignedRow[], target: AssignTarget): Promise<AssignmentOutcome | null> {
    const ticket = ++latest.current;
    return tracked(() => moveNow(rows, target, ticket));
  }

  /** Adds the category `name`, then moves `rows` into it. */
  function create(rows: readonly AssignedRow[], name: string): Promise<AssignmentOutcome | null> {
    const ticket = ++latest.current;
    const hue = freeHue(categories.filter(({ builtIn }) => builtIn === null).map((category) => category.hue));
    return tracked(async () => {
      let id: string;
      try {
        ({ id } = await creation.mutateAsync({ name, hue }));
      } catch (error) {
        const reason = reasonOf(error);
        if (!isSessionReason(reason) && ticket === latest.current)
          showToast({ title: `Nothing was moved. ${messageFor(reason)}`, tone: 'failure' });
        return null;
      }
      return moveNow(rows, { id, name }, ticket);
    });
  }

  return { move, create, busy: running > 0 };
}
