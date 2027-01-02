import { RepeatIcon } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Category } from '@/lib/category-reads';

/** A category's mark: its colour dot, or Transfer's icon, in one slot so names line up. */
export function CategoryMark({ category }: { readonly category: Category }) {
  return (
    <span aria-hidden="true" className="inline-flex size-3.5 shrink-0 items-center justify-center">
      {category.builtIn === 'transfer' ? (
        <RepeatIcon strokeWidth={1.75} className="size-3.5 text-muted-foreground" />
      ) : (
        <span className="size-2 rounded-full bg-category" style={{ '--category-colour': category.colour } as CSSProperties} />
      )}
    </span>
  );
}
