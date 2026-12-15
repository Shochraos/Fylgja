import { useCallback, useRef } from 'react';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { FocusReturnContext } from '@/hooks/focus-return';
import { useAdminUsers } from '@/lib/admin-users';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useMe } from '@/lib/session';
import { AdminCard } from './AdminCard';
import { UserRow } from './UserRow';

/** Administration → Users: every user with their state and the admin actions. */
export function UserList() {
  const users = useAdminUsers();
  const selfId = useMe().data?.user.id;
  const heading = useRef<HTMLHeadingElement>(null);
  // A dialog whose row was deleted hands focus to the card's heading.
  const focusHeading = useCallback(() => heading.current?.focus(), []);
  return (
    <FocusReturnContext value={focusHeading}>
      <AdminCard title="Users" headingRef={heading}>
        {users.data === undefined ? (
          users.isError ? (
            <div className="px-5">
              <ErrorAlert
                title="Users could not be loaded"
                message={messageFor(reasonOf(users.error))}
                onRetry={() => void users.refetch()}
              />
            </div>
          ) : (
            <div role="status" aria-label="Users, loading" className="flex flex-col gap-3 px-5">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          )
        ) : (
          <ul className="flex flex-col divide-y px-2">
            {users.data.map((user) => (
              <UserRow key={user.id} user={user} self={user.id === selfId} />
            ))}
          </ul>
        )}
      </AdminCard>
    </FocusReturnContext>
  );
}
