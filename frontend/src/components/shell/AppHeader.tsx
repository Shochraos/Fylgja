import { ChevronDownIcon } from 'lucide-react';
import type { ComponentProps, ReactNode, Ref } from 'react';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { PageTitle } from './PageTitle';
import { SyncDot } from './SyncDot';
import { SyncStatusMenu } from './SyncStatusMenu';
import { ThemeToggle } from './ThemeToggle';
import { UserMenu } from './UserMenu';
import { useSyncOverview } from './use-sync-overview';

interface AppHeaderProps {
  readonly title: string;
  /** The page-panel toggle on routes that have a panel. */
  readonly panelTrigger?: ReactNode;
  /** Makes the page title a focus target (`PageTitle`). */
  readonly titleRef?: Ref<HTMLHeadingElement>;
}

/** The sticky 56 px header: navigation toggle, page title, sync menu (from `md`), theme toggle, panel toggle, account menu. */
export function AppHeader({ title, panelTrigger, titleRef }: AppHeaderProps) {
  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-1 border-b bg-background px-2 md:gap-2 md:px-4">
      <SidebarTrigger />
      <Separator orientation="vertical" className="my-4 max-md:hidden" />
      <PageTitle title={title} {...(titleRef === undefined ? {} : { headingRef: titleRef })} />
      <SyncStatusMenu>
        <SyncStatusButton />
      </SyncStatusMenu>
      <ThemeToggle />
      {panelTrigger}
      <UserMenu />
    </header>
  );
}

/** The header's trigger of the sync menu; it takes the menu trigger's props and ref. */
function SyncStatusButton(props: ComponentProps<typeof Button>) {
  const { summary } = useSyncOverview();
  return (
    <Button type="button" variant="ghost" size="sm" className="max-md:hidden" aria-label={`Sync: ${summary.text}`} {...props}>
      <SyncDot tone={summary.tone} />
      Sync
      <ChevronDownIcon aria-hidden="true" strokeWidth={1.75} className="text-muted-foreground" />
    </Button>
  );
}
