import { EllipsisIcon, KeyRoundIcon, ShieldIcon, ShieldOffIcon, Trash2Icon, UserCheckIcon, UserXIcon } from 'lucide-react';
import { Fragment, useId, useRef, useState } from 'react';
import { FullText } from '@/components/FullText';
import { RowMenuAction } from '@/components/settings/banks/RowMenuAction';
import { UserAvatar } from '@/components/shell/UserAvatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import type { AdminUser, UserAction } from '@/lib/admin-users';
import { formatInstantDay } from '@/lib/format';
import { useLocale } from '@/lib/locale';
import { ResetPasswordDialog } from './ResetPasswordDialog';
import { UserActionDialog } from './UserActionDialog';

type RowDialog = UserAction | 'resetPassword';

interface UserRowProps {
  readonly user: AdminUser;
  /** Whether this is the signed-in admin, who can only give up their own admin rights here. */
  readonly self: boolean;
}

function signInMethodsOf({ hasPassword, hasIdentity }: AdminUser): string {
  if (hasPassword && hasIdentity) return 'Password and single sign-on';
  if (hasPassword) return 'Password';
  return hasIdentity ? 'Single sign-on' : 'No sign-in method';
}

/** One user on the Users tab: who they are, their state, and the admin actions in a menu. */
export function UserRow({ user, self }: UserRowProps) {
  const locale = useLocale();
  const titleId = useId();
  const [dialog, setDialog] = useState<RowDialog | null>(null);
  // A dialog chosen in the menu opens once the menu has closed and given focus back to its
  // trigger, so the dialog returns focus there when it closes.
  const menuChoice = useRef<RowDialog | null>(null);
  const choose = (next: RowDialog) => () => {
    menuChoice.current = next;
  };
  const parts = [signInMethodsOf(user), `Joined ${formatInstantDay(user.createdAt, locale)}`];
  const action: UserAction | null = dialog === null || dialog === 'resetPassword' ? null : dialog;

  return (
    <li aria-labelledby={titleId}>
      <Item>
        <ItemMedia>
          <UserAvatar displayName={user.displayName} hasPhoto={false} />
        </ItemMedia>
        <ItemContent>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <ItemTitle id={titleId}>
              <FullText>{user.displayName}</FullText>
            </ItemTitle>
            {self ? <Badge variant="outline">You</Badge> : null}
            {user.isAdmin ? <Badge variant="secondary">Admin</Badge> : null}
            {user.disabled ? <Badge variant="warning">Disabled</Badge> : null}
          </div>
          <ItemDescription clamp={false}>
            <FullText lines={2}>{user.username}</FullText>
          </ItemDescription>
          <ItemDescription>
            {/* The line wraps only between parts, and a no-break space keeps each dot with the part before it. */}
            {parts.map((part, index) => (
              <Fragment key={part}>
                {index === 0 ? null : '\u00a0· '}
                <span className="whitespace-nowrap">{part}</span>
              </Fragment>
            ))}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Actions for ${user.displayName}`}>
                <EllipsisIcon aria-hidden="true" strokeWidth={1.75} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-52"
              onCloseAutoFocus={() => {
                const next = menuChoice.current;
                menuChoice.current = null;
                if (next !== null) setDialog(next);
              }}
            >
              {user.isAdmin ? (
                <RowMenuAction icon={ShieldOffIcon} label="Remove admin rights" onSelect={choose('revokeAdmin')} />
              ) : (
                <RowMenuAction icon={ShieldIcon} label="Make admin" onSelect={choose('grantAdmin')} />
              )}
              {self ? null : (
                <>
                  {user.disabled ? (
                    <RowMenuAction icon={UserCheckIcon} label="Enable" onSelect={choose('enable')} />
                  ) : (
                    <RowMenuAction icon={UserXIcon} label="Disable" onSelect={choose('disable')} />
                  )}
                  <RowMenuAction icon={KeyRoundIcon} label="Reset password" onSelect={choose('resetPassword')} />
                  <DropdownMenuSeparator />
                  <RowMenuAction icon={Trash2Icon} label="Delete user" destructive onSelect={choose('delete')} />
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </ItemActions>
      </Item>
      <UserActionDialog user={user} self={self} action={action} onClose={() => setDialog(null)} />
      <ResetPasswordDialog
        user={user}
        open={dialog === 'resetPassword'}
        onOpenChange={(open) => setDialog(open ? 'resetPassword' : null)}
      />
    </li>
  );
}
