import { createFileRoute, Link, Outlet, redirect, useNavigate, useRouterState } from '@tanstack/react-router';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

// Settings: three tabs, each a route, so the user menu can open one directly.
// `/settings` itself opens the first tab.
export const Route = createFileRoute('/_app/settings')({
  ssr: false,
  beforeLoad: ({ location }) => {
    if (location.pathname.replace(/\/$/, '') === '/settings') throw redirect({ to: '/settings/profile', replace: true });
  },
  head: () => ({ meta: [{ title: 'Settings · Finance Tracker' }] }),
  staticData: { title: 'Settings' },
  component: SettingsLayout,
});

const tabs = [
  { to: '/settings/profile', label: 'Profile' },
  { to: '/settings/site', label: 'Site settings' },
  { to: '/settings/banks', label: 'Banks and sync' },
] as const;

function SettingsLayout() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();
  return (
    <Tabs value={pathname} onValueChange={(to) => void navigate({ to })} className="mx-auto w-full max-w-3xl">
      <TabsList aria-label="Settings sections" className="w-full @xl/main:w-fit">
        {tabs.map(({ to, label }) => (
          <TabsTrigger key={to} value={to} asChild>
            <Link to={to}>{label}</Link>
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={pathname} className="mt-4">
        <Outlet />
      </TabsContent>
    </Tabs>
  );
}
