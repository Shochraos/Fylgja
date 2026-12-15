import { ErrorAlert } from '@/components/states/ErrorAlert';
import { SectionSkeleton } from '@/components/states/SectionSkeleton';
import { useAdminUsers } from '@/lib/admin-users';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';

/** Administration → Users: every user with their state and the admin actions. */
export function UserList() {
  const users = useAdminUsers();
  if (users.data === undefined)
    return users.isError ? (
      <ErrorAlert title="Users could not be loaded" message={messageFor(reasonOf(users.error))} onRetry={() => void users.refetch()} />
    ) : (
      <SectionSkeleton label="Users" />
    );
  return null;
}
