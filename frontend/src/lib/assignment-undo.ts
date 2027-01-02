import { useRef, useState } from 'react';
import { reasonOf } from './api-errors';
import { messageFor } from './auth-messages';
import { freeHue } from './category-colours';
import { type AutomaticSource, automaticSource, type BookedEntry, type Category } from './category-reads';
import { type Assignment, type AssignmentOutcome, useAssignCategory, useCreateCategory } from './category-writes';
import { isSessionReason } from './session';
import { showToast } from './toast';

// Assignments on the Categories page and their undo: each assignment shows a
// toast ("Moved to Groceries", "3 moved to Transfer", "Category removed")
// whose Undo puts every saved row back into its previous category, with one
// request per previous category and source, Uncategorized included (spec,
// Transactions card). Confirming automatic categories makes them the user's
// own and shows "Confirmed" without an Undo. A later write replaces the toast
// and its Undo (ruling 14), and the toast of an earlier one that answers late
// is dropped. Undo hands the focus to the caller with the restored rows, since
// the closing toast takes it along. Creating from the search text adds the
// category in the hue furthest from the own categories' hues (`freeHue`), then
// assigns it.

/** A booked row as it was before the assignment. */
export interface AssignedRow {
  readonly id: string;
  readonly categoryId: string | null;
  /** Who chose the category; `null` without one. */
  readonly source: BookedEntry['categorySource'];
}

export function assignedRow({ id, categoryId, categorySource }: BookedEntry): AssignedRow {
  return { id, categoryId, source: categorySource };
}

/** Where rows go: a category, or `null` for Uncategorized. */
export type AssignTarget = Pick<Category, 'id' | 'name'> | null;

interface RowChoice {
  readonly id: string;
  readonly categoryId: string | null;
  readonly source?: AutomaticSource | undefined;
}

/** One assignment per category and source, in the order the rows first name them. */
function assignmentsOf(rows: readonly RowChoice[]): Assignment[] {
  const groups = new Map<string, Assignment & { readonly bookings: string[] }>();
  for (const { id, categoryId, source } of rows) {
    const key = `${categoryId}/${source}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { bookings: [id], categoryId, source });
    else group.bookings.push(id);
  }
  return [...groups.values()];
}

/**
 * The undo of moving `rows` to `targetId`. Only rows in `saved` moved. A row that was in the target by the user's own
 * choice needs nothing; an automatic one gets its source back, because the move made it the user's.
 */
export function undoAssignments(rows: readonly AssignedRow[], targetId: string | null, saved: ReadonlySet<string>): Assignment[] {
  return assignmentsOf(
    rows
      .map(({ id, categoryId, source }) => ({ id, categoryId, source: automaticSource(source) }))
      .filter(({ id, categoryId, source }) => saved.has(id) && (categoryId !== targetId || source !== undefined)),
  );
}

/** The toast after `count` rows moved to `target`. */
export function movedText(count: number, target: AssignTarget): string {
  if (target === null) return 'Category removed';
  return count === 1 ? `Moved to ${target.name}` : `${count} moved to ${target.name}`;
}

/** The toast after `count` automatic categories became the user's own. */
function confirmedText(count: number): string {
  return count === 1 ? 'Confirmed' : `${count} confirmed`;
}

/** The toast after some or all of `total` bookings failed to be `done`. */
function failedText(done: 'moved' | 'confirmed', outcome: Pick<AssignmentOutcome, 'saved' | 'error'>, total: number): string {
  const message = messageFor(outcome.error?.reason ?? 'unknown');
  return outcome.saved === 0 ? `Nothing was ${done}. ${message}` : `${outcome.saved} of ${total} ${done}. ${message}`;
}

const bookingsIn = (groups: readonly Assignment[]) => groups.flatMap(({ bookings }) => bookings);
const idsOf = (rows: readonly AssignedRow[]) => rows.map(({ id }) => id);

/**
 * Assigns, confirms, creates and undoes with toasts; `busy` while any of them runs. `returnFocus` gets the rows an
 * Undo restores, in the order they were assigned, once its toast has closed. `onSaved` gets every saved choice, those of
 * an Undo included, before the page reads its lists again.
 */
export function useCategoryAssignment(
  categories: readonly Category[],
  returnFocus: (bookings: readonly string[]) => void,
  onSaved?: (saved: readonly Assignment[]) => void,
) {
  const assignment = useAssignCategory(onSaved);
  const creation = useCreateCategory();
  const latest = useRef(0);
  // The bookings of each write that runs.
  const [running, setRunning] = useState<readonly (readonly string[])[]>([]);

  async function tracked<T>(bookings: readonly string[], work: () => Promise<T>): Promise<T> {
    setRunning((writes) => [...writes, bookings]);
    try {
      return await work();
    } finally {
      setRunning((writes) => writes.filter((write) => write !== bookings));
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
    const bookings = bookingsIn(groups);
    const outcome = await tracked(bookings, () => save(groups));
    if (outcome === null || outcome.failed === 0 || ticket !== latest.current) return;
    showToast({ title: failedText('moved', outcome, bookings.length), tone: 'failure' });
  }

  async function moveNow(rows: readonly AssignedRow[], target: AssignTarget, ticket: number): Promise<AssignmentOutcome | null> {
    const outcome = await save([{ bookings: idsOf(rows), categoryId: target?.id ?? null }]);
    if (outcome === null || ticket !== latest.current) return outcome;
    const back = undoAssignments(rows, target?.id ?? null, new Set(outcome.savedBookings));
    const restored = new Set(bookingsIn(back));
    const restoredRows = rows.flatMap(({ id }) => (restored.has(id) ? [id] : []));
    const action =
      back.length === 0 ? {} : { action: { label: 'Undo', onAction: () => void undo(back), returnFocus: () => returnFocus(restoredRows) } };
    if (outcome.failed === 0) showToast({ title: movedText(rows.length, target), tone: 'success', ...action });
    else showToast({ title: failedText('moved', outcome, rows.length), tone: 'failure', ...action });
    return outcome;
  }

  /** Moves `rows` to `target`; the outcome, or `null` when the session ended. */
  function move(rows: readonly AssignedRow[], target: AssignTarget): Promise<AssignmentOutcome | null> {
    const ticket = ++latest.current;
    return tracked(idsOf(rows), () => moveNow(rows, target, ticket));
  }

  /** Makes the automatic categories of `rows` the user's own choice; the outcome, or `null` when the session ended. */
  async function confirm(rows: readonly AssignedRow[]): Promise<AssignmentOutcome | null> {
    const ticket = ++latest.current;
    const groups = assignmentsOf(rows.map(({ id, categoryId }) => ({ id, categoryId })));
    const outcome = await tracked(idsOf(rows), () => save(groups));
    if (outcome === null || ticket !== latest.current) return outcome;
    if (outcome.failed === 0) showToast({ title: confirmedText(rows.length), tone: 'success' });
    else showToast({ title: failedText('confirmed', outcome, rows.length), tone: 'failure' });
    return outcome;
  }

  /** Adds the category `name`, then moves `rows` into it. */
  function create(rows: readonly AssignedRow[], name: string): Promise<AssignmentOutcome | null> {
    const ticket = ++latest.current;
    const hue = freeHue(categories.filter(({ builtIn }) => builtIn === null).map((category) => category.hue));
    return tracked(idsOf(rows), async () => {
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

  /** Whether a write on the booking runs. */
  const saving = (booking: string) => running.some((bookings) => bookings.includes(booking));

  return { move, confirm, create, busy: running.length > 0, saving };
}
