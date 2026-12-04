export const sessionCookieName = 'ft_session';
const sessionMaxAgeSeconds = 2_592_000;
const sessionAttributes = 'Path=/; HttpOnly; Secure; SameSite=Lax';

export function sessionCookie(token: string): string {
  return `${sessionCookieName}=${token}; ${sessionAttributes}; Max-Age=${sessionMaxAgeSeconds}`;
}

export function clearedSessionCookie(): string {
  return `${sessionCookieName}=; ${sessionAttributes}; Max-Age=0`;
}

export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie');
  if (header === null) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator !== -1 && part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return undefined;
}
