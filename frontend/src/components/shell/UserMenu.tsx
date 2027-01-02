import { Link } from '@tanstack/react-router';
import { LandmarkIcon, LogOutIcon, SettingsIcon, ShieldIcon, UserIcon } from 'lucide-react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { FullText } from '@/components/FullText';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useMe, useSignOut } from '@/lib/session';
import { UserAvatar } from './UserAvatar';

/**
 * The header's account menu: who is signed in, the three settings tabs,
 * Administration for admins, and sign-out. Signing out keeps the menu open, so a failed sign-out shows its
 * message there; closing the menu clears it.
 */
export function UserMenu() {
  const me = useMe().data;
  const signOut = useSignOut();
  if (me === undefined || me === null) return null;
  const { displayName, username } = me.user;

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (!open) signOut.reset();
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="rounded-full" aria-label={`Account menu for ${displayName}`}>
          <UserAvatar displayName={displayName} hasPhoto={me.hasPhoto} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <div className="flex items-center gap-2.5 px-2 py-1.5">
          <UserAvatar displayName={displayName} hasPhoto={me.hasPhoto} />
          <span className="flex min-w-0 flex-col">
            <FullText className="font-medium">{displayName}</FullText>
            <FullText className="text-xs text-muted-foreground">{username}</FullText>
          </span>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/settings/profile">
            <UserIcon aria-hidden="true" strokeWidth={1.75} />
            Profile
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/settings/site">
            <SettingsIcon aria-hidden="true" strokeWidth={1.75} />
            Site settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/settings/banks">
            <LandmarkIcon aria-hidden="true" strokeWidth={1.75} />
            Banks and sync
          </Link>
        </DropdownMenuItem>
        {me.user.isAdmin ? (
          <DropdownMenuItem asChild>
            <Link to="/admin/instance">
              <ShieldIcon aria-hidden="true" strokeWidth={1.75} />
              Administration
            </Link>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={signOut.isPending}
          onSelect={(event) => {
            event.preventDefault();
            signOut.mutate();
          }}
        >
          <LogOutIcon aria-hidden="true" strokeWidth={1.75} />
          {signOut.isPending ? 'Signing out' : 'Sign out'}
        </DropdownMenuItem>
        {signOut.isError ? (
          <div className="pt-2 pb-1">
            <FailureAlert message={messageFor(reasonOf(signOut.error))} />
          </div>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
