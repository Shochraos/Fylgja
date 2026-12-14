import { createFileRoute } from '@tanstack/react-router';
import { SettingsIcon } from 'lucide-react';
import { PlaceholderCard } from '@/components/states/PlaceholderCard';

export const Route = createFileRoute('/_app/settings/site')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Site settings · Finance Tracker' }] }),
  component: () => (
    <PlaceholderCard
      heading="Site settings"
      description="How Finance Tracker looks and behaves for you."
      icon={SettingsIcon}
      emptyTitle="Site settings are not built yet"
      emptyDescription="Theme, colour scheme, hidden amounts, compact tables, start page and data export will be set here."
    />
  ),
});
