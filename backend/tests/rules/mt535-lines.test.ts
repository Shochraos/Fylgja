import { expect, test } from 'bun:test';
import { lineClass, lineEndings, mt535Lines } from '../../src/banking/fints/mt535-lines';

test('classifies lines like the MT940 frame counter', () => {
  expect(lineClass(undefined)).toBe('none');
  expect(lineClass('')).toBe('blank');
  expect(lineClass('-')).toBe('dash');
  expect(lineClass('-x')).toBe('dashText');
  expect(lineClass(':16R:GENL')).toBe(':16R:');
  expect(lineClass(':28E:1/ONLY')).toBe(':28E:');
  expect(lineClass(':2X:')).toBe('colonText');
  expect(lineClass('   ')).toBe('text');
  expect(lineClass('NAME')).toBe('text');
});

test('labels the line endings', () => {
  expect(lineEndings('a')).toBe('none');
  expect(lineEndings('a\r\nb\r\n')).toBe('crlf');
  expect(lineEndings('a\nb')).toBe('lf');
  expect(lineEndings('a\rb')).toBe('cr');
  expect(lineEndings('a\r\nb\n')).toBe('mixed');
});

test('joins continuation lines into the open tag and keeps sequence tags closed', () => {
  const { lines, items } = mt535Lines(':16R:FIN\r\n:35B:ISIN X\r\n/DE/Y\r\n\r\n-\r\n:16S:FIN\r\n');
  expect(lines).toHaveLength(6);
  expect(items).toEqual([
    { kind: 'field', line: 1, tag: '16R', value: 'FIN' },
    { kind: 'field', line: 2, tag: '35B', value: 'ISIN X\n/DE/Y' },
    { kind: 'gap', line: 4 },
    { kind: 'gap', line: 5 },
    { kind: 'field', line: 6, tag: '16S', value: 'FIN' },
  ]);
});

test('stops at the first broken line after emitting the open tag', () => {
  expect(mt535Lines(':20C::SEME//A\n \n:16S:X').items).toEqual([
    { kind: 'field', line: 1, tag: '20C', value: ':SEME//A' },
    { kind: 'broken', line: 2 },
  ]);
  expect(mt535Lines(':16R:GENL\nTEXT').items).toEqual([
    { kind: 'field', line: 1, tag: '16R', value: 'GENL' },
    { kind: 'broken', line: 2 },
  ]);
  expect(mt535Lines('').items).toEqual([]);
});

test('breaks an indented tag line instead of joining it to the open field', () => {
  expect(mt535Lines(':94B::PRIC//LMAR/XETR\n :19A::HOLD//EUR5,\n\t:16S:FIN').items).toEqual([
    { kind: 'field', line: 1, tag: '94B', value: ':PRIC//LMAR/XETR' },
    { kind: 'broken', line: 2 },
  ]);
  expect(mt535Lines(':94B::PRIC//LMAR/XETR\n\t:16S:FIN').items).toEqual([
    { kind: 'field', line: 1, tag: '94B', value: ':PRIC//LMAR/XETR' },
    { kind: 'broken', line: 2 },
  ]);
});
