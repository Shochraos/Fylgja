export interface HiddenTerminal {
  readonly isTTY: boolean;
  setRawMode(mode: boolean): unknown;
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  off(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

type Outcome = { kind: 'value'; value: string | undefined } | { kind: 'error'; error: unknown };
type Mode = 'text' | 'escape' | 'csi' | 'ss3';

export function readHidden(terminal: HiddenTerminal, write: (text: string) => void, label: string): Promise<string | undefined> {
  if (!terminal.isTTY) return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    let value = '';
    let mode: Mode = 'text';
    let settled = false;

    const finish = (outcome: Outcome): void => {
      if (settled) return;
      settled = true;
      let failure = outcome.kind === 'error' ? outcome : undefined;
      const steps = [() => terminal.off('data', onData), () => terminal.setRawMode(false), () => terminal.pause(), () => write('\n')];
      for (const step of steps) {
        try {
          step();
        } catch (error) {
          failure ??= { kind: 'error', error };
        }
      }
      if (failure) reject(failure.error);
      else if (outcome.kind === 'value') resolve(outcome.value);
    };

    const consume = (character: string): Outcome | undefined => {
      if (mode === 'escape') {
        if (character === '[') mode = 'csi';
        else if (character === 'O') mode = 'ss3';
        else mode = 'text';
        return undefined;
      }
      if (mode === 'ss3') {
        mode = 'text';
        return undefined;
      }
      if (mode === 'csi') {
        const code = character.charCodeAt(0);
        if (code >= 0x40 && code <= 0x7e) mode = 'text';
        return undefined;
      }
      if (character === '\x1b') mode = 'escape';
      else if (character === '\r' || character === '\n') return { kind: 'value', value };
      else if (character === '\x03' || character === '\x04') return { kind: 'value', value: undefined };
      else if (character === '\x7f' || character === '\b') value = Array.from(value).slice(0, -1).join('');
      else if (character >= '\x20') value += character;
      return undefined;
    };

    const onData = (chunk: Buffer | string): void => {
      if (settled) return;
      try {
        const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
        for (const character of text) {
          const outcome = consume(character);
          if (outcome) {
            finish(outcome);
            return;
          }
        }
      } catch (error) {
        finish({ kind: 'error', error });
      }
    };

    try {
      terminal.on('data', onData);
      terminal.setRawMode(true);
      terminal.resume();
      write(label);
    } catch (error) {
      finish({ kind: 'error', error });
    }
  });
}
