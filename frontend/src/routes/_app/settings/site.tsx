import { createFileRoute } from '@tanstack/react-router';
import { SettingsIcon } from 'lucide-react';
import { AppearanceSettings } from '@/components/settings/AppearanceSettings';
import { PlaceholderCard } from '@/components/states/PlaceholderCard';

export const Route = createFileRoute('/_app/settings/site')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Site settings · Finance Tracker' }] }),
  component: SiteSettings,
});

function SiteSettings() {
  return (
    <div className="flex flex-col gap-6">
      <AppearanceSettings />
      <PlaceholderCard
        heading="Site settings"
        description="How Finance Tracker behaves for you."
        icon={SettingsIcon}
        emptyTitle="These settings are not built yet"
        emptyDescription="Hidden amounts, compact tables, start page and data export will be set here."
      />
    </div>
  );
}
