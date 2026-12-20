import { SectionSkeleton } from '@/components/states/SectionSkeleton';

/**
 * The dashboard while its first read runs, shaped like the default layout: Cash balance across the width, Net worth
 * and Coming up (two of five columns) on top of each other beside Banks and accounts (three of five, over both rows),
 * Recent transactions across the width. Below 48rem of content width one column in that order.
 */
export function DashboardSkeleton() {
  return (
    <div className="flex flex-col gap-6 @xl/main:gap-8">
      <SectionSkeleton label="Cash balance" />
      <div className="grid gap-6 @xl/main:gap-8 @3xl/main:grid-cols-5 @3xl/main:items-start">
        <div className="min-w-0 @3xl/main:col-span-2">
          <SectionSkeleton label="Net worth" />
        </div>
        <div className="min-w-0 @3xl/main:col-span-3 @3xl/main:row-span-2">
          <SectionSkeleton label="Banks and accounts" />
        </div>
        <div className="min-w-0 @3xl/main:col-span-2">
          <SectionSkeleton label="Coming up" />
        </div>
      </div>
      <SectionSkeleton label="Recent transactions" />
    </div>
  );
}
