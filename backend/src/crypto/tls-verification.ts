export type TlsVerificationProblem = 'tlsVerificationDisabled';

export function certificateChecksDisabled(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env.NODE_TLS_REJECT_UNAUTHORIZED;
  return value !== undefined && value !== '' && value !== '1';
}
