import { createFileRoute, Link, notFound, Outlet, redirect, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { meQuery, useMe } from '@/lib/session';

// Administration: instance settings and users, each a tab and a route, for
// admins only. Anyone else gets the app's not-found page, before any admin
// data is read. A failed or signed-out read of the user is left to the `_app`
// gate, which shows its own screen for it; when the gate's next read shows a
// member, the layout renders nothing and has the routes checked again.
export const Route = createFileRoute('/_app/admin')({
  ssr: false,
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient.ensureQueryData(meQuery).catch(() => null);
    if (me !== null && !me.user.mustChangePassword && !me.user.isAdmin) throw notFound();
    if (location.pathname.replace(/\/$/, '') === '/admin') throw redirect({ to: '/admin/instance', replace: true });
  },
  head: () => ({ meta: [{ title: 'Administration · Finance Tracker' }] }),
  staticData: { title: 'Administration' },
  component: AdminLayout,
});

const tabs = [
  { to: '/admin/instance', label: 'Instance settings' },
  { to: '/admin/users', label: 'Users' },
] as const;

function AdminLayout() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();
  const router = useRouter();
  const isAdmin = useMe().data?.user.isAdmin === true;
  useEffect(() => {
    if (!isAdmin) void router.invalidate();
  }, [isAdmin, router]);
  if (!isAdmin) return null;
  return (
    <Tabs value={pathname} onValueChange={(to) => void navigate({ to })} className="mx-auto w-full max-w-3xl">
      <TabsList aria-label="Administration sections" className="w-full @xl/main:w-fit">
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
