import type { LucideIcon } from 'lucide-react';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';

interface RowMenuActionProps {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly onSelect: () => void;
  readonly destructive?: boolean;
}

/** One item of a bank row's "More actions" menu. */
export function RowMenuAction({ icon: Icon, label, onSelect, destructive = false }: RowMenuActionProps) {
  return (
    <DropdownMenuItem variant={destructive ? 'destructive' : 'default'} onSelect={onSelect}>
      <Icon aria-hidden="true" strokeWidth={1.75} />
      {label}
    </DropdownMenuItem>
  );
}
