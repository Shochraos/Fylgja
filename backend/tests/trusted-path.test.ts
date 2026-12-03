import { expect, test } from 'bun:test';
import type { Stats } from 'node:fs';
import { isTrustedAncestor } from '../src/live-check/trusted-path';

const owner = 1000;

function directory(uid: number, mode: number, isDirectory = true): Stats {
  return { uid, mode, isDirectory: () => isDirectory } as Stats;
}

test.each([
  ['an owned private directory', directory(owner, 0o40700), true],
  ['a root-owned shared directory', directory(0, 0o40755), true],
  ['a sticky world-writable directory', directory(0, 0o41777), true],
  ['a group-writable directory', directory(owner, 0o40770), false],
  ['a world-writable directory', directory(owner, 0o40777), false],
  ['a directory of another user', directory(owner + 1, 0o40700), false],
  ['a file', directory(owner, 0o100600, false), false],
] as const)('%s is trusted: %p', (_name, info, trusted) => {
  expect(isTrustedAncestor(info, owner)).toBe(trusted);
});
