import { Skeleton } from '@/components/ui/skeleton';

/** A chart that waits for a read of its own, inside the card called `title`. */
export function ChartLoading({ title }: { readonly title: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={`${title}, loading`}>
      <Skeleton className="h-52 w-full" />
    </div>
  );
}
