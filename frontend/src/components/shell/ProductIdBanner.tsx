import { Link, useMatchRoute, useRouterState } from '@tanstack/react-router';
import { TriangleAlertIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useAdminSettings } from '@/lib/admin-settings';
import { useMe } from '@/lib/session';

/**
 * The warning above every signed-in page while the instance has no FinTS product ID, for admins only: members
 * never read the instance settings and render nothing. For an admin the status region stays mounted, empty and
 * without a box, so a screen reader announces the two sentences when they arrive in it; the box, the icon, the
 * text and the link show only once the read has answered without an ID. The save on the instance page reads the
 * settings again, so the banner goes as soon as an ID is saved. The link, left out on the instance page, sits
 * outside the region, so the region's text never changes on navigation. Following the link removes it with the
 * focus on it, so `focusTitle` moves the focus to the instance page's title once that page shows.
 */
export function ProductIdBanner({ focusTitle }: { readonly focusTitle: () => void }) {
  const admin = useMe().data?.user.isAdmin === true;
  const settings = useAdminSettings({ enabled: admin });
  const matchRoute = useMatchRoute();
  const pathname = useRouterState({ select: (state) => (state.resolvedLocation ?? state.location).pathname });
  const onInstancePage = matchRoute({ to: '/admin/instance' }) !== false;
  // Set by the link, read once by the next page change.
  const followed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on each page change; `pathname` is the trigger.
  useEffect(() => {
    if (!followed.current) return;
    followed.current = false;
    if (onInstancePage) focusTitle();
  }, [pathname]);

  if (!admin) return null;
  const shown = settings.data?.productId === null;

  return (
    <div
      data-shown={shown ? '' : undefined}
      className="flex items-start gap-3 text-sm text-foreground data-shown:border-b data-shown:border-warning/50 data-shown:bg-warning-subtle data-shown:px-4 data-shown:py-2.5 md:data-shown:px-6"
    >
      {shown ? (
        <TriangleAlertIcon aria-hidden="true" strokeWidth={1.75} className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1">
        <p role="status">{shown ? 'Bank sync is not set up yet. Set the FinTS product ID.' : null}</p>
        {shown && !onInstancePage ? (
          <Link
            to="/admin/instance"
            onClick={(event) => {
              // A modified click opens a new tab and leaves this page where it is.
              followed.current = event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
            }}
            className="rounded-sm font-medium underline underline-offset-3 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
          >
            Instance settings
          </Link>
        ) : null}
      </div>
    </div>
  );
}
