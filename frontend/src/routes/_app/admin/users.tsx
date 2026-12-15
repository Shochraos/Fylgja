import { createFileRoute } from '@tanstack/react-router';
import { UserList } from '@/components/admin/UserList';

export const Route = createFileRoute('/_app/admin/users')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Users · Finance Tracker' }] }),
  component: UserList,
});
