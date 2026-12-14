import { SectionSkeleton } from '@/components/states/SectionSkeleton';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * The shell's outline before the user is known: what the server renders for
 * every app route, and what the browser shows while the session loads. It holds
 * no user or bank data.
 */
export function ShellSkeleton() {
  return (
    <div className="flex min-h-svh">
      <div className="hidden w-14 shrink-0 border-r border-sidebar-border bg-sidebar md:block lg:w-64" />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-14 shrink-0 items-center gap-3 border-b bg-background px-4">
          <Skeleton className="size-8" />
          <Skeleton className="h-5 w-32" />
          <Skeleton className="ml-auto size-8" />
        </div>
        <div className="px-4 py-5 md:px-6 md:py-6">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
            <SectionSkeleton label="Finance Tracker" />
          </div>
        </div>
      </div>
    </div>
  );
}
