import { Link } from '@tanstack/react-router';
import { CompassIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from './EmptyState';

/** The screen for an address the app does not know. It calls no API, so it also works signed out. */
export function PageNotFound() {
  return (
    <main className="flex min-h-svh items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <EmptyState
          icon={CompassIcon}
          level={1}
          title="Page not found"
          description="This address does not lead to a page in Finance Tracker. Check it for typos, or start again from the dashboard."
          action={
            <Button asChild size="sm">
              <Link to="/">Go to the dashboard</Link>
            </Button>
          }
        />
      </div>
    </main>
  );
}
