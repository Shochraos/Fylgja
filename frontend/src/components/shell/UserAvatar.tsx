import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { usePhotoUrl } from '@/lib/profile';

interface UserAvatarProps {
  readonly displayName: string;
  readonly hasPhoto: boolean;
  /** The profile form's 56 px avatar instead of the header's. */
  readonly large?: boolean;
}

/** Up to two initials from the display name: "Testperson Alpha" → "TA". */
function initialsOf(displayName: string): string {
  const letters = displayName
    .trim()
    .split(/\s+/)
    .map((word) => Array.from(word)[0] ?? '')
    .filter((letter) => letter !== '');
  return [letters[0], letters.length > 1 ? letters.at(-1) : undefined].join('').toLocaleUpperCase();
}

/**
 * The user's profile photo when they uploaded one, their initials otherwise.
 * The photo's address names the signed-in user and this page load's photo
 * version, so after a change, or for another user signed in later in this
 * tab, every avatar loads the right photo instead of a cached copy.
 */
export function UserAvatar({ displayName, hasPhoto, large = false }: UserAvatarProps) {
  const photoUrl = usePhotoUrl();
  return (
    <Avatar size={large ? 'xl' : 'default'}>
      {hasPhoto && photoUrl !== undefined ? <AvatarImage src={photoUrl} alt="" /> : null}
      <AvatarFallback>{initialsOf(displayName)}</AvatarFallback>
    </Avatar>
  );
}
