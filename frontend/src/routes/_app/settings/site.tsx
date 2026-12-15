import { createFileRoute } from '@tanstack/react-router';
import { AppearanceSettings } from '@/components/settings/AppearanceSettings';
import { DataSettings } from '@/components/settings/DataSettings';
import { DisplaySettings } from '@/components/settings/DisplaySettings';

export const Route = createFileRoute('/_app/settings/site')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Site settings · Finance Tracker' }] }),
  component: SiteSettings,
});

function SiteSettings() {
  return (
    <div className="flex flex-col gap-6">
      <AppearanceSettings />
      <DisplaySettings />
      <DataSettings />
    </div>
  );
}
