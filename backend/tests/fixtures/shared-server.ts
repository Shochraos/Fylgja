import { afterAll, beforeAll } from 'bun:test';
import { type ApiServer, type ApiServerOptions, withServer } from './api-server';

export function sharedServer(options: ApiServerOptions = {}): () => ApiServer {
  let server: ApiServer | undefined;
  let release = (): void => undefined;
  let finished: Promise<void> = Promise.resolve();
  beforeAll(async () => {
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = (): void => undefined;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    finished = withServer(async (running) => {
      server = running;
      started();
      await held;
    }, options);
    await Promise.race([ready, finished]);
  });
  afterAll(async () => {
    release();
    await finished;
  });
  return () => {
    if (server === undefined) throw new Error('shared server not started');
    return server;
  };
}
