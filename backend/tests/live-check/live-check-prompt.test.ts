import { describe, expect, test } from 'bun:test';
import { type HiddenTerminal, readHidden } from '../../src/live-check/prompt';
import { FakeTerminal } from '../fixtures/fake-terminal';

function collector(): { writes: string[]; write: (text: string) => void } {
  const writes: string[] = [];
  return { writes, write: (text) => void writes.push(text) };
}

async function read(chunks: readonly (Buffer | string)[]): Promise<string | undefined> {
  return readHidden(new FakeTerminal(chunks), () => {}, 'PIN: ');
}

describe('readHidden', () => {
  test('returns typed text without echoing it', async () => {
    const terminal = new FakeTerminal(['secret\r']);
    const { writes, write } = collector();
    expect(await readHidden(terminal, write, 'PIN: ')).toBe('secret');
    expect(writes).toEqual(['PIN: ', '\n']);
    expect(terminal.rawModes).toEqual([true, false]);
    expect(terminal.paused).toBe(true);
    expect(terminal.listenerCount).toBe(0);
  });

  test('enables raw mode before the label is written and listens before resuming', async () => {
    const terminal = new FakeTerminal(['x\r']);
    await readHidden(terminal, (text) => void terminal.events.push(`write:${text}`), 'PIN: ');
    expect(terminal.events).toEqual(['on', 'raw:true', 'resume', 'write:PIN: ', 'off', 'raw:false', 'pause', 'write:\n']);
  });

  test('handles backspace', async () => {
    expect(await read(['abx\x7f', 'c\r'])).toBe('abc');
    expect(await read(['abx\b', 'c\r'])).toBe('abc');
  });

  test('ends at Enter and discards the rest of the chunk', async () => {
    const terminal = new FakeTerminal(['user\rpin\r', 'pin2\r']);
    expect(await readHidden(terminal, () => {}, 'User: ')).toBe('user');
    expect(await readHidden(terminal, () => {}, 'PIN: ')).toBe('pin2');
    expect(terminal.listenerCount).toBe(0);
  });

  test('accepts LF as Enter', async () => {
    expect(await read(['abc\n'])).toBe('abc');
  });

  test('ignores escape sequences', async () => {
    expect(await read(['ab', '\x1b[A', 'c\r'])).toBe('abc');
    expect(await read(['ab\x1b[Ac\r'])).toBe('abc');
    expect(await read(['ab\x1b[A\r'])).toBe('ab');
    expect(await read(['a\x1b[1;5', 'Db\r'])).toBe('ab');
    expect(await read(['a\x1bOPb\r'])).toBe('ab');
    expect(await read(['a\x1bxb\r'])).toBe('ab');
    expect(await read(['a\x1b', '[', 'Ab\r'])).toBe('ab');
  });

  test('decodes UTF-8 input', async () => {
    expect(await read([Buffer.from('ä', 'utf8'), '\r'])).toBe('ä');
    expect(await read([Buffer.from([0xc3]), Buffer.from([0xa4]), '\r'])).toBe('ä');
    expect(await read([Buffer.from('pä\r', 'utf8')])).toBe('pä');
  });

  test('keeps a leading byte order mark', async () => {
    expect(await read([Buffer.from('\uFEFFa', 'utf8'), '\r'])).toBe('\uFEFFa');
  });

  test('backspace removes a whole code point', async () => {
    expect(await read(['a😀\x7f\r'])).toBe('a');
    expect(await read(['a😀\b\r'])).toBe('a');
  });

  test('cancels on Ctrl-C and Ctrl-D', async () => {
    for (const chunk of ['ab\x03', '\x04']) {
      const terminal = new FakeTerminal([chunk]);
      const { writes, write } = collector();
      expect(await readHidden(terminal, write, 'PIN: ')).toBeUndefined();
      expect(terminal.rawModes.at(-1)).toBe(false);
      expect(terminal.paused).toBe(true);
      expect(terminal.listenerCount).toBe(0);
      expect(writes.at(-1)).toBe('\n');
    }
  });

  test.each([
    ['escape', 'ab\x1b\x03'],
    ['CSI', 'ab\x1b[1;\x03'],
    ['SS3', 'ab\x1bO\x03'],
    ['escape and Ctrl-D', 'ab\x1b\x04'],
    ['CSI and Ctrl-D', 'ab\x1b[1;\x04'],
    ['SS3 and Ctrl-D', 'ab\x1bO\x04'],
  ])('cancels from the %s state', async (_name, chunk) => {
    const terminal = new FakeTerminal([chunk, 'more\r']);
    expect(await readHidden(terminal, () => {}, 'PIN: ')).toBeUndefined();
    expect(terminal.rawModes.at(-1)).toBe(false);
    expect(terminal.listenerCount).toBe(0);
  });

  test('refuses a terminal that is not a TTY', async () => {
    const terminal = new FakeTerminal([], false);
    expect(await readHidden(terminal, () => {}, 'PIN: ')).toBeUndefined();
    expect(terminal.rawModes).toEqual([]);
    expect(terminal.events).toEqual([]);
  });

  test('cleans up and rejects when setup fails', async () => {
    class FailingTerminal extends FakeTerminal {
      override setRawMode(mode: boolean): void {
        super.setRawMode(mode);
        if (mode) throw new Error('raw mode unavailable');
      }
    }
    const terminal = new FailingTerminal(['x\r']);
    const { writes, write } = collector();
    await expect(readHidden(terminal, write, 'PIN: ')).rejects.toThrow('raw mode unavailable');
    expect(terminal.rawModes).toEqual([true, false]);
    expect(terminal.events).toContain('pause');
    expect(terminal.paused).toBe(true);
    expect(terminal.listenerCount).toBe(0);
    expect(writes).toEqual(['\n']);
  });

  test('attempts every cleanup step and rejects when one fails', async () => {
    class FailingTerminal extends FakeTerminal {
      override setRawMode(mode: boolean): void {
        super.setRawMode(mode);
        if (!mode) throw new Error('raw mode stuck');
      }
    }
    const terminal = new FailingTerminal(['x\r']);
    const { writes, write } = collector();
    await expect(readHidden(terminal, write, 'PIN: ')).rejects.toThrow('raw mode stuck');
    expect(terminal.paused).toBe(true);
    expect(terminal.listenerCount).toBe(0);
    expect(writes.at(-1)).toBe('\n');
  });

  test('the fake terminal delivers only while resumed', async () => {
    const terminal = new FakeTerminal(['a']);
    const received: string[] = [];
    terminal.on('data', (chunk) => void received.push(chunk.toString()));
    expect(terminal.paused).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(received).toEqual([]);
    terminal.resume();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(received).toEqual(['a']);
  });

  test('accepts the process terminal type', () => {
    const terminal: HiddenTerminal = process.stdin;
    expect(terminal).toBe(process.stdin);
  });
});
