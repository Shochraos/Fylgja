// How a manual bank is marked in a list: the monogram of its name, and the
// title of the group that holds the manual accounts under no bank. The Banks
// and sync tab and the dashboard both show these groups.

export const unbankedTitle = 'Accounts without a bank';

/** `TD` for "Testbank Depot": the first letters of the first two words. */
export function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter((word) => word !== '')
    .slice(0, 2)
    .map((word) => [...word][0]?.toUpperCase() ?? '')
    .join('');
}
