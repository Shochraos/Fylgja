import { CircleDashedIcon, EllipsisIcon, LockIcon, PencilIcon, Trash2Icon } from 'lucide-react';
import { type CSSProperties, type FormEvent, type ReactNode, type RefObject, useEffect, useId, useRef, useState } from 'react';
import { FullText } from '@/components/FullText';
import { RowMenuAction } from '@/components/settings/banks/RowMenuAction';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Field, FieldError, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import type { Category } from '@/lib/category-reads';
import { useUpdateCategory } from '@/lib/category-writes';
import { draftColour, draftOf, draftRefused } from '@/lib/colour-draft';
import { nameReasons } from './CategoryCreateForm';
import { ColourPicker } from './ColourPicker';

// One own category in the manager: its colour dot,
// name and this month's figures with a menu of Rename, Change colour and
// Delete, or, while edited, an inline form with name, colour, Save and Cancel.

/** What the edit form starts on: the name field (Rename) or the colour wheel (Change colour). */
export type EditStart = 'name' | 'colour';

type MenuChoice = EditStart | 'delete';

interface CategoryRowProps {
  readonly category: Category;
  /** “12 · €412.60”, or `undefined` while the month's spending is not known. */
  readonly figures: string | undefined;
  /** The form's start while the row is edited; `null` shows the row. */
  readonly editing: EditStart | null;
  /** The colours the other own categories use. */
  readonly used: ReadonlySet<string>;
  /** The row's menu button takes the focus once (after its form closed). */
  readonly refocus: boolean;
  readonly onEdit: (start: EditStart) => void;
  /** The form closed, saved or not. */
  readonly onEditDone: () => void;
  readonly onRefocused: () => void;
  readonly onDelete: () => void;
}

export function CategoryRow(props: CategoryRowProps) {
  const { category, figures, editing, refocus, onRefocused } = props;
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!refocus || editing !== null) return;
    trigger.current?.focus();
    onRefocused();
  }, [refocus, editing, onRefocused]);

  if (editing !== null) return <CategoryEditForm {...props} start={editing} />;
  return (
    <Item asChild size="dense">
      <li>
        <ItemMedia>
          <span
            aria-hidden="true"
            className="size-2.5 rounded-full bg-category"
            style={{ '--category-colour': category.colour } as CSSProperties}
          />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>
            <FullText>{category.name}</FullText>
          </ItemTitle>
          {figures === undefined ? null : (
            <ItemDescription>
              <span className="block leading-4 tabular-nums">{figures}</span>
            </ItemDescription>
          )}
        </ItemContent>
        <ItemActions>
          <RowMenu name={category.name} trigger={trigger} onEdit={props.onEdit} onDelete={props.onDelete} />
        </ItemActions>
      </li>
    </Item>
  );
}

interface RowMenuProps {
  readonly name: string;
  readonly trigger: RefObject<HTMLButtonElement | null>;
  readonly onEdit: (start: EditStart) => void;
  readonly onDelete: () => void;
}

function RowMenu({ name, trigger, onEdit, onDelete }: RowMenuProps) {
  // The choice takes effect once the menu has closed: the edit form then takes
  // the focus instead of the menu button, and Delete's dialog remembers the button.
  const choice = useRef<MenuChoice | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} type="button" variant="ghost" size="icon-sm" aria-label={`Actions for ${name}`}>
          <EllipsisIcon aria-hidden="true" strokeWidth={1.75} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-44"
        onCloseAutoFocus={(event) => {
          const next = choice.current;
          choice.current = null;
          if (next === null) return;
          if (next === 'delete') return onDelete();
          event.preventDefault();
          onEdit(next);
        }}
      >
        <RowMenuAction icon={PencilIcon} label="Rename" onSelect={() => (choice.current = 'name')} />
        <RowMenuAction icon={CircleDashedIcon} label="Change colour" onSelect={() => (choice.current = 'colour')} />
        <DropdownMenuSeparator />
        <RowMenuAction icon={Trash2Icon} label="Delete" destructive onSelect={() => (choice.current = 'delete')} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CategoryEditForm({ category, used, start, onEditDone }: CategoryRowProps & { readonly start: EditStart }) {
  const update = useUpdateCategory();
  const nameId = useId();
  const colourId = useId();
  const errorId = useId();
  const [name, setName] = useState(category.name);
  // Reset returns to this one, also when the category is read again meanwhile.
  const [startColour] = useState(category.colour);
  const [draft, setDraft] = useState(() => draftOf(startColour));
  const hexField = useRef<HTMLInputElement>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const message = refusal === null ? null : messageFor(refusal);
  const nameRefused = refusal !== null && nameReasons.has(refusal);
  const nameInput = useRef<HTMLInputElement>(null);
  // The form replaces the row the user chose Rename on, so the focus moves into it.
  useEffect(() => {
    if (start === 'name') nameInput.current?.focus();
  }, [start]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (update.isPending) return;
    const trimmed = name.trim();
    if (trimmed === '') {
      setRefusal('categoryNameInvalid');
      return;
    }
    if (draftRefused(draft)) {
      setRefusal(null);
      hexField.current?.focus();
      return;
    }
    const colour = draftColour(draft);
    const change = {
      ...(trimmed === category.name ? {} : { name: trimmed }),
      ...(colour === category.colour ? {} : { colour }),
    };
    if (Object.keys(change).length === 0) return onEditDone();
    setRefusal(null);
    update.mutate({ id: category.id, ...change }, { onSuccess: onEditDone, onError: (error) => setRefusal(reasonOf(error)) });
  };

  return (
    <li className="mx-2 my-1 rounded-md border bg-card p-3 shadow-xs">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field data-invalid={nameRefused || undefined}>
          <FieldLabel htmlFor={nameId}>Name</FieldLabel>
          <Input
            ref={nameInput}
            id={nameId}
            type="text"
            autoComplete="off"
            value={name}
            aria-invalid={nameRefused || undefined}
            aria-describedby={nameRefused ? errorId : undefined}
            onChange={(event) => setName(event.target.value)}
          />
          {nameRefused ? <FieldError id={errorId}>{message}</FieldError> : null}
        </Field>
        <Field>
          <FieldTitle id={colourId}>Colour</FieldTitle>
          <ColourPicker
            aria-labelledby={colourId}
            value={draft}
            onValueChange={setDraft}
            resetColour={startColour}
            used={used}
            focusOnMount={start === 'colour'}
            hexFieldRef={hexField}
          />
        </Field>
        {message !== null && !nameRefused ? <FieldError>{message}</FieldError> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onEditDone}>
            Cancel
          </Button>
          <Button type="submit" size="sm" aria-disabled={update.isPending}>
            {update.isPending ? <Spinner aria-hidden="true" /> : null}
            Save
          </Button>
        </div>
      </form>
    </li>
  );
}

interface BuiltInRowProps {
  readonly name: string;
  readonly mark: ReactNode;
  readonly figures: string | undefined;
}

/** Uncategorized or Transfer: listed with a lock instead of a menu. */
export function BuiltInRow({ name, mark, figures }: BuiltInRowProps) {
  return (
    <Item asChild size="dense">
      <li>
        <ItemMedia>{mark}</ItemMedia>
        <ItemContent>
          <ItemTitle>
            <FullText>{name}</FullText>
          </ItemTitle>
          {figures === undefined ? null : (
            <ItemDescription>
              <span className="block leading-4 tabular-nums">{figures}</span>
            </ItemDescription>
          )}
        </ItemContent>
        <ItemActions>
          <span className="flex size-8 items-center justify-center text-muted-foreground">
            <LockIcon aria-hidden="true" strokeWidth={1.75} className="size-3.5" />
            <span className="sr-only">Cannot be changed</span>
          </span>
        </ItemActions>
      </li>
    </Item>
  );
}
