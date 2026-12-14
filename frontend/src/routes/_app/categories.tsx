import { createFileRoute } from '@tanstack/react-router';
import { TagsIcon } from 'lucide-react';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { PlaceholderCard } from '@/components/states/PlaceholderCard';

// Spending by category and the transactions to sort (#45 builds its content).
export const Route = createFileRoute('/_app/categories')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Categories · Finance Tracker' }] }),
  staticData: { title: 'Categories', panel: { page: 'categories', Content: CategoriesPanel } },
  component: Categories,
});

function Categories() {
  return (
    <div className="grid gap-6 @xl/main:gap-8">
      <PlaceholderCard
        heading="Spending"
        description="Where your money went, by category."
        icon={TagsIcon}
        emptyTitle="Categories are not built yet"
        emptyDescription="Spending charts by category and your transactions, ready to sort into categories, will show here."
      />
    </div>
  );
}

function CategoriesPanel() {
  return (
    <>
      <PagePanelSection title="Categories">
        <p className="text-sm text-muted-foreground">Create, rename and colour your categories here.</p>
      </PagePanelSection>
      <PagePanelSection title="Chart">
        <p className="text-sm text-muted-foreground">How the spending charts group small shares and pending entries.</p>
      </PagePanelSection>
    </>
  );
}
