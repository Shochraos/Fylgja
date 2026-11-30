import type { HiddenTerminal } from '../../src/live-check/prompt';

type DataListener = (chunk: Buffer | string) => void;

export class FakeTerminal implements HiddenTerminal {
  readonly rawModes: boolean[] = [];
  readonly events: string[] = [];
  paused = true;
  private readonly queue: (Buffer | string)[];
  private readonly listeners = new Set<DataListener>();
  private pumping = false;

  constructor(
    chunks: readonly (Buffer | string)[],
    readonly isTTY = true,
  ) {
    this.queue = [...chunks];
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  setRawMode(mode: boolean): void {
    this.rawModes.push(mode);
    this.events.push(`raw:${mode}`);
  }

  on(_event: 'data', listener: DataListener): void {
    this.listeners.add(listener);
    this.events.push('on');
    this.schedule();
  }

  off(_event: 'data', listener: DataListener): void {
    this.listeners.delete(listener);
    this.events.push('off');
  }

  resume(): void {
    this.paused = false;
    this.events.push('resume');
    this.schedule();
  }

  pause(): void {
    this.paused = true;
    this.events.push('pause');
  }

  private schedule(): void {
    if (this.pumping || this.queue.length === 0) return;
    this.pumping = true;
    setTimeout(() => {
      this.pumping = false;
      const chunk = this.queue[0];
      if (chunk === undefined || this.paused || this.listeners.size === 0) return;
      this.queue.shift();
      for (const listener of [...this.listeners]) listener(chunk);
      this.schedule();
    }, 0);
  }
}
