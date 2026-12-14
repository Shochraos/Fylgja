import { Skeleton } from '@/components/ui/skeleton';

interface SectionSkeletonProps {
  /** What is loading, for screen readers: "Dashboard" reads as "Dashboard, loading". */
  readonly label: string;
}

/** A card-shaped placeholder while a section loads: a heading line, a figure and a block. */
export function SectionSkeleton({ label }: SectionSkeletonProps) {
  return (
    <div role="status" aria-busy="true" aria-label={`${label}, loading`} className="flex flex-col gap-4 rounded-xl border bg-card p-5">
      <div className="flex items-center justify-between gap-4">
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-4 w-1/5" />
      </div>
      <Skeleton className="h-8 w-40" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}
