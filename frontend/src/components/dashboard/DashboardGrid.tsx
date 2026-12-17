import type { ReactNode } from 'react';
import { SectionSkeleton } from '@/components/states/SectionSkeleton';
import { cn } from '@/lib/utils';

interface DashboardGridProps {
  readonly trend?: ReactNode;
  readonly netWorth?: ReactNode;
  readonly banks?: ReactNode;
  readonly upcoming?: ReactNode;
  readonly recent?: ReactNode;
}

/**
 * The dashboard's card layout. Below 48rem of content width one column in this
 * order; from 48rem the month trend spans the width, net worth and Coming up
 * (two of five columns) stand on top of each other beside banks and accounts
 * (three of five, over both rows), and recent transactions span the width below.
 * The middle grid carries `data-dashboard-columns` while Coming up shows: its
 * rule in `app.css` gives any extra height of banks and accounts to the second
 * row, so Coming up stays one gap below net worth.
 */
export function DashboardGrid({ trend, netWorth, banks, upcoming, recent }: DashboardGridProps) {
  const withUpcoming = isShown(upcoming);
  return (
    <div className="flex flex-col gap-6 @xl/main:gap-8">
      <GridSlot>{trend}</GridSlot>
      <div
        data-dashboard-columns={withUpcoming ? '' : undefined}
        className="grid gap-6 @xl/main:gap-8 @3xl/main:grid-cols-5 @3xl/main:items-start"
      >
        <GridSlot className="@3xl/main:col-span-2">{netWorth}</GridSlot>
        <GridSlot className={withUpcoming ? '@3xl/main:col-span-3 @3xl/main:row-span-2' : '@3xl/main:col-span-3'}>{banks}</GridSlot>
        <GridSlot className="@3xl/main:col-span-2">{upcoming}</GridSlot>
      </div>
      <GridSlot>{recent}</GridSlot>
    </div>
  );
}

/** Whether a slot holds a card: a section switched off passes `null`. */
function isShown(card: ReactNode): boolean {
  return card !== undefined && card !== null && card !== false;
}

function GridSlot({ className, children }: { readonly className?: string; readonly children: ReactNode }) {
  if (!isShown(children)) return null;
  return <div className={cn('min-w-0', className)}>{children}</div>;
}

/** The grid while the page's first read runs: one card-shaped skeleton per card. */
export function DashboardGridSkeleton() {
  return (
    <DashboardGrid
      trend={<SectionSkeleton label="Cash balance" />}
      netWorth={<SectionSkeleton label="Net worth" />}
      banks={<SectionSkeleton label="Banks and accounts" />}
      upcoming={<SectionSkeleton label="Coming up" />}
      recent={<SectionSkeleton label="Recent transactions" />}
    />
  );
}
