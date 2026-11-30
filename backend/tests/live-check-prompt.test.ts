import { describe, expect, test } from 'bun:test';
import { type HiddenTerminal, readHidden } from '../src/live-check/prompt';
import { FakeTerminal } from './fixtures/fake-terminal';

function collector(): { writes: string[]; write: (text: string) => void } {
  const writes: string[] = [];
  return { writes, write: (text) => void writes.push(text) };
}

describe('readHidden', () => {
  test('returns typed text without echoing it', async () => {
    const terminal = new FakeTerminal(['secret\r']);
    const { writes, write } = collector();
    expect(await readHidden(terminal, write, 'PIN: ')).toBe('secret');
    expect(writes).toEqual(['PIN: ', '\n']);
    expect(terminal.rawModes).toEqual([true, false]);
    expect(terminal.paused).toBe(true);
  });

  test('handles backspace', async () => {
    expect(await readHidden(new FakeTerminal(['abx\x7f', 'c\r']), () => {}, 'PIN: ')).toBe('abc');
    expect(await readHidden(new FakeTerminal(['abx\b', 'c\r']), () => {}, 'PIN: ')).toBe('abc');
  });

  test('ends at Enter and discards the rest of the chunk', async () => {
    const terminal = new FakeTerminal(['user\rpin\r', 'pin2\r']);
    expect(await readHidden(terminal, () => {}, 'User: ')).toBe('user');
    expect(await readHidden(terminal, () => {}, 'PIN: ')).toBe('pin2');
  });

  test('accepts LF as Enter', async () => {
    expect(await readHidden(new FakeTerminal(['abc\n']), () => {}, 'PIN: ')).toBe('abc');
  });

  test('ignores escape sequences', async () => {
    expect(await readHidden(new FakeTerminal(['ab', '\x1b[A', 'c\r']), () => {}, 'PIN: ')).toBe('abc');
  });

  test('cancels on Ctrl-C and Ctrl-D', async () => {
    for (const chunk of ['ab\x03', '\x04']) {
      const terminal = new FakeTerminal([chunk]);
      const { writes, write } = collector();
      expect(await readHidden(terminal, write, 'PIN: ')).toBeUndefined();
      expect(terminal.rawModes.at(-1)).toBe(false);
      expect(terminal.paused).toBe(true);
      expect(writes.at(-1)).toBe('\n');
    }
  });

  test('refuses a terminal that is not a TTY', async () => {
    const terminal = new FakeTerminal([], false);
    expect(await readHidden(terminal, () => {}, 'PIN: ')).toBeUndefined();
    expect(terminal.rawModes).toEqual([]);
  });

  test('accepts the process terminal type', () => {
    const terminal: HiddenTerminal = process.stdin;
    expect(terminal).toBe(process.stdin);
  });
});
