const usernamePattern = /^[a-z0-9._-]{3,64}$/;
const outsideUsernameSet = /[^a-z0-9._-]/gu;
const edgePunctuation = /^[._-]+|[._-]+$/g;
const fallbackUsername = 'user';
const minimumLength = 3;
const maximumLength = 64;

export function normalizeUsername(text: string): string | undefined {
  const username = text.trim().toLowerCase();
  return usernamePattern.test(username) ? username : undefined;
}

export function usernameFromClaim(claim: unknown): string {
  if (typeof claim !== 'string') return fallbackUsername;
  const username = claim
    .normalize('NFC')
    .toLowerCase()
    .replace(outsideUsernameSet, '-')
    .slice(0, maximumLength)
    .replace(edgePunctuation, '');
  return username.length < minimumLength ? fallbackUsername : username;
}
