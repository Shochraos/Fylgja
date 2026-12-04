import type { FrameEndings, FrameLine } from './failure-stage';

export type Mt535Item =
  | { readonly kind: 'field'; readonly line: number; readonly tag: string; readonly value: string }
  | { readonly kind: 'gap'; readonly line: number }
  | { readonly kind: 'broken'; readonly line: number };

export interface Mt535Lines {
  readonly lines: readonly string[];
  readonly endings: FrameEndings;
  readonly items: readonly Mt535Item[];
}

const tagLine = /^:(\d\d[A-Z]?):(.*)$/;
const tagPrefix = /^:\d\d[A-Z]?:/;
const sequenceTags: ReadonlySet<string> = new Set(['16R', '16S']);
const endingKinds: readonly FrameEndings[] = ['crlf', 'lf', 'cr'];

export function lineClass(line: string | undefined): FrameLine {
  if (line === undefined) return 'none';
  if (line === '') return 'blank';
  if (line === '-') return 'dash';
  if (line.startsWith('-')) return 'dashText';
  const tag = tagPrefix.exec(line);
  if (tag) return tag[0] as FrameLine;
  return line.startsWith(':') ? 'colonText' : 'text';
}

export function lineEndings(text: string): FrameEndings {
  const found = [/\r\n/, /(?<!\r)\n/, /\r(?!\n)/].map((ending) => ending.test(text));
  const kinds = found.filter(Boolean).length;
  if (kinds === 0) return 'none';
  return kinds > 1 ? 'mixed' : (endingKinds[found.indexOf(true)] ?? 'mixed');
}

function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

interface OpenField {
  readonly line: number;
  readonly tag: string;
  readonly parts: string[];
}

function tokenize(lines: readonly string[]): Mt535Item[] {
  const items: Mt535Item[] = [];
  let open: OpenField | undefined;
  const close = () => {
    if (open) items.push({ kind: 'field', line: open.line, tag: open.tag, value: open.parts.join('\n') });
    open = undefined;
  };
  for (const [index, text] of lines.entries()) {
    const line = index + 1;
    const tag = tagLine.exec(text);
    if (tag?.[1] !== undefined) {
      close();
      open = { line, tag: tag[1], parts: [tag[2] ?? ''] };
      if (sequenceTags.has(tag[1])) close();
    } else if (text === '' || text === '-') {
      close();
      items.push({ kind: 'gap', line });
    } else if (open && text.trim() !== '' && !text.trimStart().startsWith(':')) {
      open.parts.push(text);
    } else {
      close();
      items.push({ kind: 'broken', line });
      return items;
    }
  }
  close();
  return items;
}

export function mt535Lines(text: string): Mt535Lines {
  const lines = splitLines(text);
  return { lines, endings: lineEndings(text), items: tokenize(lines) };
}
