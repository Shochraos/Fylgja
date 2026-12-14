import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';

interface UserAvatarProps {
  readonly displayName: string;
  readonly hasPhoto: boolean;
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

/** The user's profile photo when they uploaded one, their initials otherwise. */
export function UserAvatar({ displayName, hasPhoto }: UserAvatarProps) {
  return (
    <Avatar>
      {hasPhoto ? <AvatarImage src="/api/profile/photo" alt="" /> : null}
      <AvatarFallback>{initialsOf(displayName)}</AvatarFallback>
    </Avatar>
  );
}
