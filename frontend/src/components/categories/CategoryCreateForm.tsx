import { type FormEvent, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { categorySwatch, lowestFreeSlot } from '@/lib/category-colours';
import type { Category } from '@/lib/category-reads';
import { useCreateCategory } from '@/lib/category-writes';
import { cn } from '@/lib/utils';
import { ColorSwatchGroup } from './ColorSwatchGroup';

// The manager's create row (mockup `CategoryCreateForm`): a colour button that
// opens the swatches, the name and Add. Until the user picks a colour, the new
// category takes the lowest colour no category uses (ruling 15).

/** The reasons that concern the name the user typed. */
export const nameReasons: ReadonlySet<string> = new Set(['categoryNameInvalid', 'categoryNameTaken']);

export function CategoryCreateForm({ categories }: { readonly categories: readonly Category[] }) {
  const create = useCreateCategory();
  const inputId = useId();
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<number | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const colour = chosen ?? lowestFreeSlot(categories);
  const used = new Set(categories.map((category) => category.colour));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    const trimmed = name.trim();
    if (trimmed === '') {
      setRefusal('categoryNameInvalid');
      return;
    }
    setRefusal(null);
    create.mutate(
      { name: trimmed, colour },
      {
        onSuccess: () => {
          setName('');
          setChosen(null);
          input.current?.focus();
        },
        onError: (error) => setRefusal(reasonOf(error)),
      },
    );
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Popover open={picking} onOpenChange={setPicking}>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="icon" aria-label={`Colour for the new category: Colour ${colour}`}>
              <span aria-hidden="true" className={cn('size-3.5 rounded-full', categorySwatch(colour))} />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-auto">
            <ColorSwatchGroup
              aria-label="Colour"
              value={colour}
              onValueChange={setChosen}
              used={used}
              onPointerPick={() => setPicking(false)}
            />
          </PopoverContent>
        </Popover>
        <label htmlFor={inputId} className="sr-only">
          New category name
        </label>
        <Input
          ref={input}
          id={inputId}
          type="text"
          placeholder="New category"
          autoComplete="off"
          value={name}
          aria-invalid={refusal !== null && nameReasons.has(refusal) ? true : undefined}
          aria-describedby={refusal === null ? undefined : errorId}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" aria-disabled={create.isPending}>
          {create.isPending ? <Spinner aria-hidden="true" /> : null}
          Add
        </Button>
      </div>
      {refusal === null ? null : <FieldError id={errorId}>{messageFor(refusal)}</FieldError>}
    </form>
  );
}
