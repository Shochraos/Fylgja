const localHostPattern = /^(localhost|127\.0\.0\.1):\d{1,5}$/;

export function isAllowedOrigin(request: { origin: string | null; host: string | null }, publicUrl: URL | undefined): boolean {
  const { origin, host } = request;
  if (origin === null) return false;
  if (publicUrl !== undefined) return origin === publicUrl.origin;
  return host !== null && localHostPattern.test(host) && origin === `http://${host}`;
}
