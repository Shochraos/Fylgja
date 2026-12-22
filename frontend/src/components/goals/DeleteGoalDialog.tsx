import { useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { tagCount } from '@/lib/goal-figures';
import type { Goal } from '@/lib/goal-reads';
import { useDeleteGoal } from '@/lib/goal-writes';

interface DeleteGoalDialogProps {
  /** The goal to delete; `null` closes the dialog. */
  readonly target: Goal | null;
  readonly onClose: () => void;
}

function consequenceOf(goal: Goal): string {
  const tags = tagCount(goal) ?? 0;
  const removed = tags === 0 ? 'the goal' : `the goal and its ${tags} ${tags === 1 ? 'tag' : 'tags'}`;
  return `This removes ${removed}. Your bookings stay.`;
}

export function DeleteGoalDialog({ target, onClose }: DeleteGoalDialogProps) {
  const remove = useDeleteGoal();
  // The goal's name stays while the dialog fades out.
  const [shown, setShown] = useState(target);
  if (target !== null && target !== shown) setShown(target);
  const close = () => {
    remove.reset();
    onClose();
  };
  return (
    <AlertDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !remove.isPending) close();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {shown?.name}?</AlertDialogTitle>
          <AlertDialogDescription>{shown === null ? null : consequenceOf(shown)}</AlertDialogDescription>
        </AlertDialogHeader>
        {remove.isError ? <FailureAlert message={messageFor(reasonOf(remove.error))} /> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {/* A plain button: the dialog stays open while the deletion runs and when it fails. */}
          <Button
            type="button"
            variant="destructive"
            aria-disabled={remove.isPending}
            onClick={() => (target === null ? undefined : remove.mutate(target.id, { onSuccess: close }))}
          >
            {remove.isPending ? <Spinner aria-hidden="true" /> : null}
            Delete goal
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
