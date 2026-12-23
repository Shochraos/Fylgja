import { type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { type CardRoom, CardRoomContext, FollowsContentContext, measureRoom, sameRoom } from './card-room';

// The shell of every card on the card grid. While the card follows its content
// it is a plain card. At a set height the header stays in place and the rest
// scrolls below it: a chart in it takes the height that is left, down to its
// smallest height, before anything scrolls.

interface GridCardProps {
  /** The ID of the card's heading, which names the card and its scrolling part. */
  readonly labelledBy: string;
  /** Newer content is on its way while the card still shows the last one. */
  readonly busy?: boolean;
  /** The title and the controls beside it. */
  readonly header: ReactNode;
  readonly children: ReactNode;
}

export function GridCard({ labelledBy, busy = false, header, children }: GridCardProps) {
  return (
    <section aria-labelledby={labelledBy} aria-busy={busy || undefined} className="set-height:h-full">
      <Card className="set-height:h-full">
        {header}
        <CardScroll labelledBy={labelledBy}>{children}</CardScroll>
      </Card>
    </section>
  );
}

interface CardScrollProps {
  readonly labelledBy: string;
  readonly children: ReactNode;
}

/** A card's content below its header. It takes the focus only while it scrolls, so the keyboard can scroll it. */
function CardScroll({ labelledBy, children }: CardScrollProps) {
  const scroll = useRef<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<CardRoom | null>(null);
  const [scrolls, setScrolls] = useState(false);
  const followsContent = useContext(FollowsContentContext);

  const measure = useRef(() => {
    if (scroll.current === null || content.current === null) return;
    const next = measureRoom(scroll.current, content.current);
    setRoom((current) => (sameRoom(current, next) ? current : next));
    setScrolls(scroll.current.scrollHeight - scroll.current.clientHeight > 1);
  }).current;
  // The card may have new content, or a height it did not have before.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    if (scroll.current === null || content.current === null) return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroll.current);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [measure]);

  return (
    // The padding keeps the focus rings of the first and the last control clear of the clip; the negative margins take
    // the top one back and let the content scroll to the card's bottom edge. Nothing scrolls sideways: a chart is wider
    // than its card for the frame in which a scrollbar appears.
    <div
      ref={scroll}
      data-card-scroll=""
      {...(scrolls ? { tabIndex: 0, role: 'group', 'aria-labelledby': labelledBy } : {})}
      className="contents set-height:-mt-1 set-height:-mb-5 set-height:flex set-height:min-h-0 set-height:flex-1 set-height:flex-col set-height:overflow-x-hidden set-height:overflow-y-auto set-height:rounded-b-xl set-height:pt-1 set-height:pb-5 set-height:focus-visible:-outline-offset-2"
    >
      <div ref={content} className="contents set-height:flex set-height:shrink-0 set-height:grow set-height:flex-col set-height:gap-4">
        <CardRoomContext value={followsContent ? null : room}>{children}</CardRoomContext>
      </div>
    </div>
  );
}
