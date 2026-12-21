import { type CSSProperties, type FormEvent, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { freeHue, hueText } from '@/lib/category-colours';
import type { Category } from '@/lib/category-reads';
import { useCreateCategory } from '@/lib/category-writes';
import { HuePicker } from './HuePicker';

// The manager's create row (mockup `CategoryCreateForm`): a colour button that
// opens the hue picker, the name and Add. Until the user picks a hue, the new
// category takes the one furthest from the hues of the own categories
// (`freeHue`); the built-in Transfer is drawn with its icon and does not count.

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
  const ownHues = categories.filter(({ builtIn }) => builtIn === null).map(({ hue }) => hue);
  const hue = chosen ?? freeHue(ownHues);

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
      { name: trimmed, hue },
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
            <Button type="button" variant="outline" size="icon" aria-label={`Colour for the new category: ${hueText(hue)}`}>
              <span aria-hidden="true" className="size-3.5 rounded-full bg-category" style={{ '--category-hue': hue } as CSSProperties} />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72">
            <HuePicker
              aria-label="Colour"
              value={hue}
              onValueChange={setChosen}
              used={new Set(ownHues)}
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
