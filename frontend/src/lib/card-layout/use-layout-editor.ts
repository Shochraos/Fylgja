import { useCallback, useEffect, useRef, useState } from 'react';
import type { CardLayout } from '../../../../backend/src/preferences/card-layout';
import { useViewOptions, type ViewOptions, type ViewOptionsControl, type ViewPage } from '../view-options';
import type { LayoutEdit } from './layout-edits';

// Edit mode of a page's card grid. The page holds the draft while it is
// mounted, so leaving the page drops it without asking (the draft is a layout,
// not entered data). Nothing saves while editing: Done after an edit saves the
// whole options with the new layout once, Done without one only leaves edit
// mode (a never-edited page keeps `layout: null` and follows the default),
// Reset layout saves `layout: null` at once, Cancel drops the draft. Every
// edit that changes the draft names itself in the live region.

export interface Announcement {
  readonly text: string;
  /** Changes with every announcement, so the live region speaks a repeated sentence again. */
  readonly key: number;
}

export interface LayoutEditor {
  readonly page: ViewPage;
  readonly editing: boolean;
  /** The layout being edited; `null` outside edit mode. */
  readonly draft: CardLayout | null;
  /** What the live region says about the last edit. */
  readonly announcement: Announcement | null;
  /** Edit mode can start: the page's options are read and no page reset runs. */
  readonly available: boolean;
  /** Starts editing `shown`: the cards the page shows now, in their clamped sizes. */
  readonly start: (shown: CardLayout) => void;
  readonly cancel: () => void;
  /** Saves `rendered`, the cards the grid shows in the slots they show at, when an edit applied; leaves edit mode. */
  readonly done: (rendered: CardLayout) => void;
  /** Saves `layout: null` (the page's default) at once and leaves edit mode. */
  readonly resetLayout: () => void;
  /** Changes the draft without an edit of the user: nothing is announced, and Done has nothing more to save. */
  readonly settle: (change: (draft: CardLayout) => CardLayout) => void;
  /** Applies `edit` to the draft; answers the new draft, or `null` when the edit could not apply. */
  readonly apply: (edit: (draft: CardLayout) => LayoutEdit) => CardLayout | null;
}

/** Saves `layout` as the page's layout through `change`, which sends the whole options object. */
function saveLayout<P extends ViewPage>(change: ViewOptionsControl<ViewOptions<P>>['change'], layout: CardLayout | null): void {
  // The layout functions work on the generic layout, whose card types are strings; every card came from this
  // page's layout or catalogue, and the backend validates the page's types on save.
  change({ layout: layout as ViewOptions<P>['layout'] } as Partial<ViewOptions<P>>);
}

export function useLayoutEditor<P extends ViewPage>(page: P): LayoutEditor {
  const view = useViewOptions(page);
  const [draft, setDraftState] = useState<CardLayout | null>(null);
  // The draft as of the last edit, so two edits before a render build on each other.
  const latest = useRef<CardLayout | null>(null);
  // Whether an edit applied since edit mode started; Done saves only then.
  const changed = useRef(false);
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const { change, resetting } = view;

  const setDraft = useCallback((next: CardLayout | null) => {
    latest.current = next;
    setDraftState(next);
  }, []);

  // A page reset replaces the options the draft started from.
  useEffect(() => {
    if (resetting) setDraft(null);
  }, [resetting, setDraft]);

  const settle = useCallback(
    (change: (current: CardLayout) => CardLayout) => {
      if (latest.current !== null) setDraft(change(latest.current));
    },
    [setDraft],
  );

  const apply = useCallback(
    (edit: (current: CardLayout) => LayoutEdit): CardLayout | null => {
      const current = latest.current;
      if (current === null) return null;
      const { layout, announcement: text } = edit(current);
      if (text === null) return null;
      changed.current = true;
      setDraft(layout);
      setAnnouncement((previous) => ({ text, key: (previous?.key ?? 0) + 1 }));
      return layout;
    },
    [setDraft],
  );

  return {
    page,
    editing: draft !== null,
    draft,
    announcement: draft === null ? null : announcement,
    available: view.options !== undefined && !resetting,
    start: (shown) => {
      if (latest.current !== null) return;
      changed.current = false;
      setAnnouncement(null);
      setDraft(shown);
    },
    cancel: () => setDraft(null),
    done: (rendered) => {
      if (changed.current) saveLayout(change, rendered);
      setDraft(null);
    },
    resetLayout: () => {
      saveLayout(change, null);
      setDraft(null);
    },
    settle,
    apply,
  };
}
