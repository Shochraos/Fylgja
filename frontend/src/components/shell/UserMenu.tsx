import { Link } from '@tanstack/react-router';
import { LandmarkIcon, LogOutIcon, SettingsIcon, UserIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useMe, useSignOut } from '@/lib/session';
import { UserAvatar } from './UserAvatar';

/** The header's account menu: who is signed in, the three settings tabs and sign-out. */
export function UserMenu() {
  const me = useMe().data;
  const signOut = useSignOut();
  if (me === undefined || me === null) return null;
  const { displayName, username } = me.user;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="rounded-full" aria-label={`Account menu for ${displayName}`}>
          <UserAvatar displayName={displayName} hasPhoto={me.hasPhoto} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <div className="flex items-center gap-2.5 px-2 py-1.5">
          <UserAvatar displayName={displayName} hasPhoto={me.hasPhoto} />
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{displayName}</span>
            <span className="truncate text-xs text-muted-foreground">{username}</span>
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
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={signOut.isPending} onSelect={() => signOut.mutate()}>
          <LogOutIcon aria-hidden="true" strokeWidth={1.75} />
          {signOut.isPending ? 'Signing out' : 'Sign out'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
