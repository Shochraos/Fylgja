import { Skeleton } from '@/components/ui/skeleton';

/** A chart that waits for a read of its own, inside the card called `title`. */
export function ChartLoading({ title }: { readonly title: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={`${title}, loading`} className="set-height:flex set-height:grow set-height:flex-col">
      <Skeleton className="h-52 w-full set-height:h-auto set-height:min-h-40 set-height:grow" />
    </div>
  );
}
