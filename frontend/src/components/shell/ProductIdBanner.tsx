import { Link, useMatchRoute } from '@tanstack/react-router';
import { TriangleAlertIcon } from 'lucide-react';
import { useAdminSettings } from '@/lib/admin-settings';
import { useMe } from '@/lib/session';

/**
 * The warning above every signed-in page while the instance has no FinTS product ID, for admins only: members
 * never read the instance settings. It shows only once the read has answered without an ID, and the save on the
 * instance page reads the settings again, so it goes as soon as an ID is saved. The status region holds only
 * the two sentences, so they never change on navigation; the link, left out on the instance page, sits beside it.
 */
export function ProductIdBanner() {
  const admin = useMe().data?.user.isAdmin === true;
  const settings = useAdminSettings({ enabled: admin });
  const matchRoute = useMatchRoute();
  if (!admin || settings.data?.productId !== null) return null;
  const onInstancePage = matchRoute({ to: '/admin/instance' }) !== false;

  return (
    <div className="flex items-start gap-3 border-b border-warning/50 bg-warning-subtle px-4 py-2.5 text-sm text-foreground md:px-6">
      <TriangleAlertIcon aria-hidden="true" strokeWidth={1.75} className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1">
        <p role="status">Bank sync is not set up yet. Set the FinTS product ID.</p>
        {onInstancePage ? null : (
          <Link
            to="/admin/instance"
            className="rounded-sm font-medium underline underline-offset-3 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Instance settings
          </Link>
        )}
      </div>
    </div>
  );
}
