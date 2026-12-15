import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { usePhotoVersion } from '@/lib/profile';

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
 * The photo's address carries this page load's photo version, so after a
 * change every avatar loads the new photo instead of a cached copy.
 */
export function UserAvatar({ displayName, hasPhoto, large = false }: UserAvatarProps) {
  const version = usePhotoVersion();
  return (
    <Avatar size={large ? 'xl' : 'default'}>
      {hasPhoto ? <AvatarImage src={`/api/profile/photo?v=${version}`} alt="" /> : null}
      <AvatarFallback>{initialsOf(displayName)}</AvatarFallback>
    </Avatar>
  );
}
