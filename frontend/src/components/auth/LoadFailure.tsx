import { Button } from '@/components/ui/button';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { AuthLayout } from './AuthLayout';
import { FailureAlert } from './FailureAlert';

interface LoadFailureProps {
  /** The error of the read the screen could not do without. */
  readonly error: unknown;
  readonly retry: () => void;
}

/** A screen whose first API read failed: the fixed message for its reason and a retry. */
export function LoadFailure({ error, retry }: LoadFailureProps) {
  return (
    <AuthLayout title="Finance Tracker could not load">
      <div className="flex flex-col gap-6">
        <FailureAlert message={messageFor(reasonOf(error))} />
        <Button type="button" className="w-full" onClick={retry}>
          Try again
        </Button>
      </div>
    </AuthLayout>
  );
}
