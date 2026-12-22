import { Link } from '@tanstack/react-router';
import { PlusIcon, TargetIcon } from 'lucide-react';
import { type Ref, useCallback, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { FocusReturnContext } from '@/hooks/focus-return';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import type { GoalAccounts } from '@/lib/goal-accounts';
import type { Goal } from '@/lib/goal-reads';
import { useChangeGoal } from '@/lib/goal-writes';
import { isSessionReason } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { DeleteGoalDialog } from './DeleteGoalDialog';
import { GoalBookingsDialog } from './GoalBookingsDialog';
import { type GoalAction, GoalCard } from './GoalCard';
import { GoalDialog, type GoalTarget } from './GoalDialog';

interface GoalBoardProps {
  /** Active goals first, then by name. */
  readonly goals: readonly Goal[];
  readonly accounts: GoalAccounts;
}

/** The active goals, the archived ones under their own heading, and the dialogs that add, change and delete them. */
export function GoalBoard({ goals, accounts }: GoalBoardProps) {
  const archivedId = useId();
  const change = useChangeGoal();
  const [target, setTarget] = useState<GoalTarget | null>(null);
  const [open, setOpen] = useState(false);
  // Each opening starts the form over.
  const [opening, setOpening] = useState(0);
  const [deleting, setDeleting] = useState<Goal | null>(null);
  // By ID: the dialog follows the goal while its tags change.
  const [bookingsOf, setBookingsOf] = useState<string | null>(null);
  const [bookingsOpen, setBookingsOpen] = useState(false);
  const [moved, setMoved] = useState<string | null>(null);
  const forgetMoved = useCallback(() => setMoved(null), []);
  // Takes the focus when what opened a dialog is gone: the empty state's button or a deleted goal's menu.
  const addControl = useRef<HTMLElement | null>(null);
  const holdAddControl = useCallback((element: HTMLElement | null) => {
    if (element !== null) addControl.current = element;
  }, []);

  const show = (next: GoalTarget) => {
    setTarget(next);
    setOpening(opening + 1);
    setOpen(true);
  };
  const archive = async (goal: Goal, archived: boolean) => {
    try {
      await change.mutateAsync({ id: goal.id, change: { archived } });
      setMoved(goal.id);
    } catch (error) {
      const reason = reasonOf(error);
      if (isSessionReason(reason)) return;
      showToast({ title: `${goal.name} was not ${archived ? 'archived' : 'restored'}. ${messageFor(reason)}`, tone: 'failure' });
    }
  };
  const act = (action: GoalAction, goal: Goal) => {
    switch (action) {
      case 'edit':
        return show({ mode: 'edit', goal });
      case 'delete':
        return setDeleting(goal);
      case 'bookings':
        setBookingsOf(goal.id);
        return setBookingsOpen(true);
      case 'archive':
      case 'restore':
        return void archive(goal, action === 'archive');
    }
  };

  const card = (goal: Goal, level: 2 | 3) => (
    <li key={goal.id}>
      <GoalCard goal={goal} level={level} refocus={moved === goal.id} onRefocused={forgetMoved} onAction={act} />
    </li>
  );
  const listed = goals.find(({ id }) => id === bookingsOf);
  const active = goals.filter(({ archived }) => !archived);
  const archived = goals.filter((goal) => goal.archived);
  const add = <AddGoal ref={holdAddControl} possible={accounts.balance.length > 0} onAdd={() => show({ mode: 'add' })} />;

  return (
    <FocusReturnContext value={() => addControl.current?.focus()}>
      {goals.length === 0 ? (
        <Empty>
          <EmptyMedia>
            <TargetIcon aria-hidden="true" strokeWidth={1.75} />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle role="heading" aria-level={2}>
              No goals yet
            </EmptyTitle>
          </EmptyHeader>
          <EmptyContent>{add}</EmptyContent>
        </Empty>
      ) : (
        <div className="flex flex-col gap-6 @xl/main:gap-8">
          <div className="flex flex-col gap-4">
            <div className="flex justify-end">{add}</div>
            {active.length === 0 ? (
              <p className="text-sm text-muted-foreground">No active goals</p>
            ) : (
              <ul className="grid gap-4 @xl/main:gap-6 @3xl/main:grid-cols-2">{active.map((goal) => card(goal, 2))}</ul>
            )}
          </div>
          {archived.length === 0 ? null : (
            <section aria-labelledby={archivedId} className="flex flex-col gap-4">
              <h2 id={archivedId} className="text-base font-semibold">
                Archived
              </h2>
              <ul className="grid gap-4 @xl/main:gap-6 @3xl/main:grid-cols-2">{archived.map((goal) => card(goal, 3))}</ul>
            </section>
          )}
        </div>
      )}
      {target === null ? null : <GoalDialog key={opening} target={target} accounts={accounts} open={open} onOpenChange={setOpen} />}
      {listed === undefined ? null : <GoalBookingsDialog goal={listed} open={bookingsOpen} onOpenChange={setBookingsOpen} />}
      <DeleteGoalDialog target={deleting} onClose={() => setDeleting(null)} />
    </FocusReturnContext>
  );
}

interface AddGoalProps {
  readonly ref: Ref<HTMLElement>;
  /** Whether the user owns an account a goal can count on. */
  readonly possible: boolean;
  readonly onAdd: () => void;
}

/** "Add goal", or the way to the bank settings while there is no account to count on. */
function AddGoal({ ref, possible, onAdd }: AddGoalProps) {
  if (!possible) {
    return (
      <Button asChild>
        <Link ref={ref as Ref<HTMLAnchorElement>} to="/settings/banks">
          Add a bank first
        </Link>
      </Button>
    );
  }
  return (
    <Button ref={ref as Ref<HTMLButtonElement>} type="button" onClick={onAdd}>
      <PlusIcon aria-hidden="true" strokeWidth={1.75} />
      Add goal
    </Button>
  );
}
