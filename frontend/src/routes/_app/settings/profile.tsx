import { createFileRoute } from '@tanstack/react-router';
import { ProfileForm } from '@/components/settings/ProfileForm';

export const Route = createFileRoute('/_app/settings/profile')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Profile · Finance Tracker' }] }),
  component: ProfileForm,
});
