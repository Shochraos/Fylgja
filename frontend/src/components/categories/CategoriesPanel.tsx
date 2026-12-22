import { OptionSwitch } from '@/components/dashboard/DashboardPanel';
import { LayoutPanelSection } from '@/components/layout/LayoutPanelSection';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Skeleton } from '@/components/ui/skeleton';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useViewOptions } from '@/lib/view-options';
import { AutomaticCategories } from './AutomaticCategories';
import { CategoryManager } from './CategoryManager';

// The Categories page's right panel: the layout's edit mode, the category
// manager, the automatic categories, then the chart options, whose switches
// save through the page's view options. The charts read those too, so a change
// shows in them at once.

export function CategoriesPanel() {
  return (
    <>
      <LayoutPanelSection />
      <CategoryManager />
      <AutomaticCategories />
      <ChartOptions />
    </>
  );
}

function ChartOptions() {
  const view = useViewOptions('categories');
  const { options, change, resetting: inactive } = view;
  return (
    <PagePanelSection title="Charts">
      {options === undefined ? (
        view.isError ? (
          <ErrorAlert title="Page settings could not be loaded" message={messageFor(reasonOf(view.error))} onRetry={view.retry} />
        ) : (
          <div role="status" aria-busy="true" aria-label="Chart options, loading" className="flex flex-col gap-3">
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-full" />
          </div>
        )
      ) : (
        <>
          <OptionSwitch
            label="Group small shares"
            checked={options.groupSmallShares}
            inactive={inactive}
            onChange={(on) => change({ groupSmallShares: on })}
          />
          <OptionSwitch
            label="Include pending entries"
            checked={options.includePending}
            inactive={inactive}
            onChange={(on) => change({ includePending: on })}
          />
        </>
      )}
    </PagePanelSection>
  );
}
