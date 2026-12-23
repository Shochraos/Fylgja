import { createContext, useContext } from 'react';

// What a card of a set height has room for. `GridCard` measures its scrolling
// part and offers the figures here; the parts of the card choose their form by
// them. A part that only the card's full form shows carries `data-full-form`.

export interface CardRoom {
  /** The pixels the scrolling part shows at once. */
  readonly height: number;
  /** The width of the scrolling part. This and the height count in its scrollbars, so none of them changes the form. */
  readonly width: number;
  /** The pixels of the content without the parts only the full form has, whether those show or not. */
  readonly rest: number;
}

/** Whether the card around is measured as if it followed its content (`use-content-rows.ts`): then no room limits its form. */
export const FollowsContentContext = createContext(false);

/** `null` in a card that follows its content. */
export const CardRoomContext = createContext<CardRoom | null>(null);

/** The room of the card around the calling component; `null` while the card follows its content. */
export function useCardRoom(): CardRoom | null {
  return useContext(CardRoomContext);
}

/**
 * Whether the card shows its full form: always where it follows its content, else while `needed` more pixels fit beside
 * its other content.
 */
export function useFullForm(needed: number): boolean {
  const room = useCardRoom();
  return room === null || room.height >= room.rest + needed;
}

/** The pixels `part` adds to the column it stands in: its own and the column's gap. */
function addedBy(part: HTMLElement): number {
  const { height } = part.getBoundingClientRect();
  const column = part.parentElement;
  if (height === 0 || column === null || column.childElementCount < 2) return height;
  return height + (Number.parseFloat(getComputedStyle(column).rowGap) || 0);
}

/** The room of `scroll`, a card's scrolling part around `content`; `null` while neither has a box, as in a card that follows its content. */
export function measureRoom(scroll: HTMLElement, content: HTMLElement): CardRoom | null {
  const first = content.firstElementChild;
  const last = content.lastElementChild;
  if (scroll.offsetHeight === 0 || first === null || last === null) return null;
  const { paddingTop, paddingBottom } = getComputedStyle(scroll);
  const { scrollTop } = scroll;
  // Read without a scrollbar: it narrows the content, so a form that scrolls would otherwise measure a larger rest than
  // the one it replaced, and the two could take turns forever.
  scroll.style.overflowY = 'hidden';
  const shown = last.getBoundingClientRect().bottom - first.getBoundingClientRect().top;
  const parts = [...content.querySelectorAll<HTMLElement>('[data-full-form]')];
  const rest = shown - parts.reduce((sum, part) => sum + addedBy(part), 0);
  scroll.style.overflowY = '';
  scroll.scrollTop = scrollTop;
  return {
    height: scroll.offsetHeight - Number.parseFloat(paddingTop) - Number.parseFloat(paddingBottom),
    width: scroll.offsetWidth,
    rest,
  };
}

/** Whether two rooms are the same to the pixel. */
export function sameRoom(a: CardRoom | null, b: CardRoom | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a.height - b.height) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.rest - b.rest) < 1;
}
