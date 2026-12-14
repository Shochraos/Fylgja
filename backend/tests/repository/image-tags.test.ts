import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../../.github/scripts/image-tags.sh', import.meta.url));

function imageTags(refType: string, refName: string, remoteTags: string[] = []) {
  const result = Bun.spawnSync(['bash', script, refType, refName], {
    stdin: new TextEncoder().encode(remoteTags.map((tag) => `${tag}\n`).join('')),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const tags = result.stdout
    .toString()
    .split('\n')
    .filter((line) => line !== '');
  return { exitCode: result.exitCode, tags };
}

const released = ['v1.1.0', 'v1.1.5', 'v1.2.0', 'v1.3.0-rc.1'];

test.each([
  ['a push to main', 'branch', 'main', [], ['latest']],
  ['the highest stable version', 'tag', 'v1.2.0', released, ['1.2.0', 'release']],
  ['a fix for an older line', 'tag', 'v1.1.5', released, ['1.1.5']],
  ['a pre-release above every stable version', 'tag', 'v1.3.0-rc.1', released, ['1.3.0-rc.1']],
  ['a version that is higher only by number, not by text', 'tag', 'v1.10.0', ['v1.9.0', 'v1.10.0'], ['1.10.0', 'release']],
  ['a version beside other tags that are not versions', 'tag', 'v2.0.0', ['v2.0.0', 'v3', 'notes'], ['2.0.0', 'release']],
  ['a pre-release of exactly 128 characters', 'tag', `v1.2.3-${'a'.repeat(122)}`, [], [`1.2.3-${'a'.repeat(122)}`]],
])('tags %s', (_name, refType, refName, remoteTags, expected) => {
  expect(imageTags(refType, refName, remoteTags)).toEqual({ exitCode: 0, tags: expected });
});

test.each([
  ['another branch', 'branch', 'feature'],
  ['a tag without a patch number', 'tag', 'v1.2'],
  ['a tag that is no version', 'tag', 'vnext'],
  ['a version with a leading zero', 'tag', 'v01.2.3'],
  ['build metadata, which image tags cannot hold', 'tag', 'v1.2.3+build.5'],
  ['an unknown ref type', 'pull', 'v1.2.3'],
  ['a pre-release longer than the 128 characters of an image tag', 'tag', `v1.2.3-${'a'.repeat(123)}`],
])('refuses %s and prints no tag', (_name, refType, refName) => {
  expect(imageTags(refType, refName, [refName])).toEqual({ exitCode: 1, tags: [] });
});
