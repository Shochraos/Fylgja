const clientUrlVariables = ['DATABASE_URL', 'POSTGRES_URL', 'PGURL', 'PG_URL', 'TLS_DATABASE_URL', 'TLS_POSTGRES_DATABASE_URL'] as const;

function isClientVariable(name: string): boolean {
  return name.startsWith('PG') || (clientUrlVariables as readonly string[]).includes(name);
}

export function clearDatabaseClientEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of Object.keys(env)) {
    if (isClientVariable(name)) delete env[name];
  }
}
