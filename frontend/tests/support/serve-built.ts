// Serves the production build for the Playwright suite: Bun.serve with the
// built `dist/server/server.js` handler, the same one the API server mounts.

interface PageHandler {
  fetch(request: Request): Promise<Response>;
}

const builtEntry = new URL('../../dist/server/server.js', import.meta.url).href;

async function loadHandler(): Promise<PageHandler> {
  const module: { default?: Partial<PageHandler> } = await import(builtEntry);
  const handler = module.default;
  if (typeof handler?.fetch !== 'function') throw new Error('dist/server/server.js has no default export with fetch; run the build first.');
  return handler as PageHandler;
}

export function serveBuilt(port: number): { stop(): Promise<void> } {
  const handler = loadHandler();
  const server = Bun.serve({ port, hostname: 'localhost', fetch: async (request) => (await handler).fetch(request) });
  return { stop: () => server.stop(true) };
}

if (import.meta.main) {
  const port = Number(process.env.PORT);
  if (!Number.isInteger(port) || port <= 0) throw new Error('PORT must name the port to serve the build on.');
  // Fail at start, not at the first request, when the build is missing.
  await loadHandler();
  serveBuilt(port);
}
