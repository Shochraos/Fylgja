const maxCauseDepth = 5;

export interface PostgresErrorMatch {
  readonly sqlState: string;
  readonly constraint?: string;
}

interface ErrorFields {
  readonly errno?: unknown;
  readonly code?: unknown;
  readonly constraint?: unknown;
  readonly cause?: unknown;
}

function matches({ errno, code, constraint }: ErrorFields, match: PostgresErrorMatch): boolean {
  const sameState = errno === match.sqlState || code === match.sqlState;
  return sameState && (match.constraint === undefined || constraint === match.constraint);
}

export function hasPostgresError(error: unknown, match: PostgresErrorMatch): boolean {
  let current = error;
  for (let depth = 0; depth < maxCauseDepth && typeof current === 'object' && current !== null; depth += 1) {
    const fields = current as ErrorFields;
    if (matches(fields, match)) return true;
    current = fields.cause;
  }
  return false;
}
