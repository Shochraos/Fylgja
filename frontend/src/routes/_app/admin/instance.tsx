import { createFileRoute } from '@tanstack/react-router';
import { InstanceSettings } from '@/components/admin/InstanceSettings';

export const Route = createFileRoute('/_app/admin/instance')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Instance settings · Finance Tracker' }] }),
  component: InstanceSettings,
});
