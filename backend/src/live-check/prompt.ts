export interface HiddenTerminal {
  readonly isTTY: boolean;
  setRawMode(mode: boolean): unknown;
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  off(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

export function readHidden(terminal: HiddenTerminal, write: (text: string) => void, label: string): Promise<string | undefined> {
  if (!terminal.isTTY) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    let value = '';
    const finish = (result: string | undefined): void => {
      terminal.setRawMode(false);
      terminal.pause();
      write('\n');
      resolve(result);
    };
    const onData = (chunk: Buffer | string): void => {
      terminal.off('data', onData);
      const text = typeof chunk === 'string' ? chunk : chunk.toString('latin1');
      if (!text.startsWith('\x1b')) {
        for (const character of text) {
          if (character === '\r' || character === '\n') {
            finish(value);
            return;
          }
          if (character === '\x03' || character === '\x04') {
            finish(undefined);
            return;
          }
          if (character === '\x7f' || character === '\b') value = value.slice(0, -1);
          else if (character >= '\x20') value += character;
        }
      }
      terminal.on('data', onData);
    };
    write(label);
    terminal.setRawMode(true);
    terminal.resume();
    terminal.on('data', onData);
  });
}
