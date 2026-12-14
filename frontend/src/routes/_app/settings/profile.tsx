import { createFileRoute } from '@tanstack/react-router';
import { UserIcon } from 'lucide-react';
import { PlaceholderCard } from '@/components/states/PlaceholderCard';

export const Route = createFileRoute('/_app/settings/profile')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Profile · Finance Tracker' }] }),
  component: () => (
    <PlaceholderCard
      heading="Profile"
      description="How you appear in Finance Tracker. Only you can see this."
      icon={UserIcon}
      emptyTitle="Profile settings are not built yet"
      emptyDescription="Your photo, name, language and region, first day of the week and password will be managed here."
    />
  ),
});
