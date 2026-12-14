// Where to go after signing in. Only a same-origin relative path that starts
// with a single `/` passes; `//host`, `/\host`, absolute URLs and anything that
// resolves to another origin fall back to `/`.

const relativePath = /^\/(?![/\\])/;
const probeOrigin = 'https://app.invalid';

export function safeRedirect(value: unknown): string {
  if (typeof value !== 'string' || !relativePath.test(value)) return '/';
  try {
    return new URL(value, probeOrigin).origin === probeOrigin ? value : '/';
  } catch {
    return '/';
  }
}
