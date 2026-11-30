import type { HiddenTerminal } from '../../src/live-check/prompt';

type DataListener = (chunk: Buffer | string) => void;

export class FakeTerminal implements HiddenTerminal {
  readonly rawModes: boolean[] = [];
  paused = false;
  private readonly queue: string[];
  private readonly listeners = new Set<DataListener>();

  constructor(
    chunks: readonly string[],
    readonly isTTY = true,
  ) {
    this.queue = [...chunks];
  }

  setRawMode(mode: boolean): void {
    this.rawModes.push(mode);
  }

  on(_event: 'data', listener: DataListener): void {
    this.listeners.add(listener);
    const chunk = this.queue.shift();
    if (chunk === undefined) return;
    setTimeout(() => {
      if (this.listeners.has(listener)) listener(chunk);
    }, 0);
  }

  off(_event: 'data', listener: DataListener): void {
    this.listeners.delete(listener);
  }

  resume(): void {
    this.paused = false;
  }

  pause(): void {
    this.paused = true;
  }
}
