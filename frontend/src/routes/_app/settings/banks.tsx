import { createFileRoute } from '@tanstack/react-router';
import { BankConnections } from '@/components/settings/banks/BankConnections';

export const Route = createFileRoute('/_app/settings/banks')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Banks and sync · Fylgja' }] }),
  component: BanksSettings,
});

function BanksSettings() {
  return <BankConnections />;
}
