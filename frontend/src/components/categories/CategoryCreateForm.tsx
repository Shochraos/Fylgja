import { type CSSProperties, type FormEvent, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import type { Category } from '@/lib/category-reads';
import { useCreateCategory } from '@/lib/category-writes';
import { type ColourDraft, draftColour, draftOf, draftRefused } from '@/lib/colour-draft';
import { colourText } from '@/lib/colour-names';
import { newCategoryColour } from '@/lib/new-category-colour';
import { ColourPicker } from './ColourPicker';

// The manager's create row: a colour button that
// opens the colour picker, the name and Add. Until the user picks a colour, the
// new category takes one far from those of the own categories
// (`newCategoryColour`). A hex text that is no colour stays in the closed picker,
// and Add then opens it at that field instead of saving.

/** The reasons that concern the name the user typed. */
export const nameReasons: ReadonlySet<string> = new Set(['categoryNameInvalid', 'categoryNameTaken']);

export function CategoryCreateForm({ categories }: { readonly categories: readonly Category[] }) {
  const create = useCreateCategory();
  const inputId = useId();
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const hexField = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<ColourDraft | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const startColour = newCategoryColour(categories);
  const draft = chosen ?? draftOf(startColour);
  const colour = draftColour(draft);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    const trimmed = name.trim();
    if (trimmed === '') {
      setRefusal('categoryNameInvalid');
      return;
    }
    setRefusal(null);
    if (draftRefused(draft)) {
      setPicking(true);
      return;
    }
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
            <Button type="button" variant="outline" size="icon" aria-label={`Colour for the new category: ${colourText(colour)}`}>
              <span
                aria-hidden="true"
                className="size-3.5 rounded-full bg-category"
                style={{ '--category-colour': colour } as CSSProperties}
              />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="max-h-(--radix-popover-content-available-height) w-72 overflow-x-hidden overflow-y-auto"
            onOpenAutoFocus={(event) => {
              if (!draftRefused(draft)) return;
              event.preventDefault();
              hexField.current?.focus();
            }}
          >
            <ColourPicker
              aria-label="Colour"
              value={draft}
              onValueChange={setChosen}
              resetColour={startColour}
              used={new Set(categories.filter(({ builtIn }) => builtIn === null).map((category) => category.colour))}
              hexFieldRef={hexField}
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
