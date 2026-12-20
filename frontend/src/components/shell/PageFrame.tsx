import type { ReactNode, Ref } from 'react';
import { AppHeader } from './AppHeader';

interface PageFrameProps {
  readonly title: string;
  readonly panelTrigger?: ReactNode;
  /** The right panel, beside `main`. */
  readonly panel?: ReactNode;
  /** Makes the page title a focus target (`PageTitle`). */
  readonly titleRef?: Ref<HTMLHeadingElement>;
  readonly children: ReactNode;
}

/**
 * Everything right of the sidebar: the header, then `main` and the page panel
 * side by side. `main` is the `main` container, so content follows its width,
 * which both sidebars change, rather than the viewport's.
 */
export function PageFrame({ title, panelTrigger, panel, titleRef, children }: PageFrameProps) {
  return (
    <>
      <AppHeader title={title} panelTrigger={panelTrigger} {...(titleRef === undefined ? {} : { titleRef })} />
      <div className="flex min-h-0 flex-1 items-start">
        <main id="main" className="@container/main min-w-0 flex-1 px-4 py-5 md:px-6 md:py-6">
          <div className="mx-auto flex w-full max-w-6xl flex-col">{children}</div>
        </main>
        {panel}
      </div>
    </>
  );
}
