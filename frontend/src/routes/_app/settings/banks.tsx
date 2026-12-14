import { createFileRoute } from '@tanstack/react-router';
import { LandmarkIcon } from 'lucide-react';
import { PlaceholderCard } from '@/components/states/PlaceholderCard';

export const Route = createFileRoute('/_app/settings/banks')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Banks and sync · Finance Tracker' }] }),
  component: () => (
    <PlaceholderCard
      heading="Banks and sync"
      description="Your bank connections and how they sync."
      icon={LandmarkIcon}
      emptyTitle="Bank settings are not built yet"
      emptyDescription="Your bank connections with their sync status and actions, and automatic sync, will be managed here."
    />
  ),
});
