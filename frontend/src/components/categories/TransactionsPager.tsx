import { Pagination, PaginationContent, PaginationItem, PaginationNext, PaginationPrevious } from '@/components/ui/pagination';

// The transactions table's footer: which rows the page shows of how many, and
// Previous and Next around "Page 1 of 2". The ends stay focusable but inactive
// (`aria-disabled`), so the focus does not drop when the last page is reached.

/** The number of pages `total` rows fill at `size` rows a page; at least one. */
export function pageCount(total: number, size: number): number {
  return Math.max(1, Math.ceil(total / size));
}

interface TransactionsPagerProps {
  /** From 1. */
  readonly page: number;
  readonly size: number;
  /** The rows the chosen filter lists over every page. */
  readonly total: number;
  /** The rows of this page. */
  readonly shown: number;
  readonly onPage: (page: number) => void;
}

export function TransactionsPager({ page, size, total, shown, onPage }: TransactionsPagerProps) {
  const pages = pageCount(total, size);
  const first = (page - 1) * size + 1;
  const last = first + shown - 1;
  const atFirst = page <= 1;
  const atLast = page >= pages;

  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground tabular-nums">
        {first} to {last} of {total}
      </p>
      <Pagination className="mx-0 w-fit">
        <PaginationContent>
          <PaginationItem>
            <PaginationPrevious aria-disabled={atFirst || undefined} onClick={() => onPage(page - 1)} />
          </PaginationItem>
          <PaginationItem>
            <span className="px-1 text-sm tabular-nums">
              Page {page} of {pages}
            </span>
          </PaginationItem>
          <PaginationItem>
            <PaginationNext aria-disabled={atLast || undefined} onClick={() => onPage(page + 1)} />
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  );
}
