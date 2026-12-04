import type { FrameEndings, FrameLine } from './failure-stage';
import {
  acquisitionPrice,
  marketPrice,
  type PageMark,
  pageMark,
  type Quantity,
  qualified,
  quantity,
  type Safekeeping,
  type Security,
  type SwiftAmount,
  safekeeping,
  security,
  swiftAmount,
  swiftDate,
} from './mt535-fields';
import { lineClass, type Mt535Item, mt535Lines } from './mt535-lines';
import type { DepotPrice } from './types';

export type { SwiftAmount } from './mt535-fields';

export type Mt535Rule =
  | 'genl'
  | 'sequence'
  | 'page'
  | 'safekeeping'
  | 'date'
  | 'holding'
  | 'quantity'
  | 'price'
  | 'value'
  | 'total'
  | 'text'
  | 'end';

export interface Mt535Position {
  readonly line: number;
  readonly lines: number;
  readonly expected: Mt535Rule;
  readonly found: FrameLine;
  readonly previous: FrameLine;
  readonly endings: FrameEndings;
}

export interface Mt535Holding {
  readonly isin?: string;
  readonly wkn?: string;
  readonly name?: string;
  readonly quantity: string;
  readonly quantityKind: 'units' | 'nominal';
  readonly price?: DepotPrice;
  readonly priceDate?: string;
  readonly value?: SwiftAmount;
  readonly acquisitionPrice?: SwiftAmount;
}

export interface Mt535Statement {
  readonly safekeeping: { readonly bankCode: string; readonly account: string };
  readonly statementDate: string;
  readonly pages: number;
  readonly holdings: readonly Mt535Holding[];
  readonly total?: SwiftAmount;
}

export type Mt535Result =
  | { readonly kind: 'parsed'; readonly statement: Mt535Statement }
  | { readonly kind: 'rejected'; readonly reason: 'depotInvalid' | 'depotIncomplete'; readonly position: Mt535Position };

type RejectReason = 'depotInvalid' | 'depotIncomplete';

class Mt535Rejection extends Error {
  constructor(
    readonly reason: RejectReason,
    readonly expected: Mt535Rule,
    readonly line: number,
  ) {
    super();
  }
}

function check(condition: unknown, expected: Mt535Rule, line: number, reason: RejectReason = 'depotInvalid'): asserts condition {
  if (!condition) throw new Mt535Rejection(reason, expected, line);
}

function once<T>(current: T | undefined, next: T | undefined, expected: Mt535Rule, line: number): T {
  check(current === undefined && next !== undefined, expected, line);
  return next;
}

interface Message {
  page?: PageMark;
  safekeeping?: Safekeeping;
  date?: string;
  active?: string;
  addinfo: boolean;
  readonly holdings: Mt535Holding[];
}

interface Draft {
  security?: Security;
  quantity?: Quantity;
  price?: DepotPrice;
  priceDate?: string;
  value?: SwiftAmount;
  acquisitionPrice?: SwiftAmount;
}

interface Frame {
  readonly name: string;
  readonly holding?: Draft;
}

const sequenceName = /^[A-Z]{1,8}$/;
const topLevel: ReadonlySet<string> = new Set(['FIN', 'SUBSAFE', 'ADDINFO']);

function holdingOf(draft: Draft, found: Security, held: Quantity): Mt535Holding {
  return Object.freeze({
    ...found,
    quantity: held.value,
    quantityKind: held.kind,
    ...(draft.price === undefined ? {} : { price: draft.price }),
    ...(draft.priceDate === undefined ? {} : { priceDate: draft.priceDate }),
    ...(draft.value === undefined ? {} : { value: draft.value }),
    ...(draft.acquisitionPrice === undefined ? {} : { acquisitionPrice: draft.acquisitionPrice }),
  });
}

class StatementBuilder {
  private readonly messages: Message[] = [];
  private readonly frames: Frame[] = [];
  private messageOpen = false;
  private total: SwiftAmount | undefined;

  item(item: Mt535Item): void {
    check(item.kind !== 'broken', 'text', item.line);
    if (item.kind === 'gap') {
      check(this.frames.length === 0, 'text', item.line);
      this.messageOpen = false;
      return;
    }
    if (item.tag === '16R' || item.tag === '16S') {
      check(sequenceName.test(item.value), 'sequence', item.line);
      if (item.tag === '16R') this.open(item.value, item.line);
      else this.close(item.value, item.line);
      return;
    }
    this.field(item.tag, item.value, item.line);
  }

  finish(line: number): Mt535Statement {
    check(this.frames.length === 0, 'end', line);
    const first = this.messages[0];
    const last = this.messages.at(-1);
    check(first?.safekeeping && first.date && last?.page, 'end', line);
    check(last.page.mark !== 'MORE', 'page', line, 'depotIncomplete');
    return Object.freeze({
      safekeeping: first.safekeeping,
      statementDate: first.date,
      pages: this.messages.length,
      holdings: Object.freeze(this.messages.flatMap((message) => message.holdings)),
      ...(this.total === undefined ? {} : { total: this.total }),
    });
  }

  private current(line: number): Message {
    const message = this.messages.at(-1);
    check(message, 'genl', line);
    return message;
  }

  private open(name: string, line: number): void {
    const parent = this.frames.at(-1);
    if (parent === undefined) this.openTopLevel(name, line);
    else if (parent.name === 'SUBSAFE' && this.frames.length === 1) check(name === 'FIN', 'sequence', line);
    else check(name !== 'FIN' && name !== 'GENL', 'sequence', line);
    if (name === 'FIN') {
      check(!this.current(line).addinfo, 'sequence', line);
      check(this.current(line).active !== 'N', 'holding', line);
    }
    this.frames.push(name === 'FIN' ? { name, holding: {} } : { name });
  }

  private openTopLevel(name: string, line: number): void {
    if (name === 'GENL') {
      this.messages.push({ addinfo: false, holdings: [] });
      this.messageOpen = true;
      return;
    }
    check(this.messageOpen, 'genl', line);
    check(topLevel.has(name), 'sequence', line);
    if (name === 'ADDINFO') {
      check(!this.current(line).addinfo, 'sequence', line);
      this.current(line).addinfo = true;
    }
  }

  private close(name: string, line: number): void {
    const frame = this.frames.pop();
    check(frame?.name === name, 'sequence', line);
    if (name === 'GENL' && this.frames.length === 0) {
      check(this.current(line).page, 'page', line);
      check(this.current(line).safekeeping, 'safekeeping', line);
      check(this.current(line).date, 'date', line);
    }
    if (frame.holding) {
      check(frame.holding.security, 'holding', line);
      check(frame.holding.quantity, 'quantity', line);
      this.current(line).holdings.push(holdingOf(frame.holding, frame.holding.security, frame.holding.quantity));
    }
  }

  private field(tag: string, value: string, line: number): void {
    const frame = this.frames.at(-1);
    if (frame === undefined) check(false, this.messageOpen ? 'sequence' : 'genl', line);
    if (frame.holding) this.holdingField(frame.holding, tag, value, line);
    else if (this.frames.length === 1 && frame.name === 'GENL') this.generalField(tag, value, line);
    else if (this.frames.length === 1 && frame.name === 'ADDINFO') this.totalField(tag, value, line);
    else if (this.frames.length === 1 && frame.name === 'SUBSAFE') this.subsafeField(tag, value, line);
  }

  private subsafeField(tag: string, value: string, line: number): void {
    if ((tag !== '97A' && tag !== '97B') || !value.startsWith(':SAFE/')) return;
    const field = qualified(value);
    const expected = this.current(line).safekeeping;
    const account = tag === '97A' && field ? safekeeping(field.rest) : undefined;
    const same = account !== undefined && account.bankCode === expected?.bankCode && account.account === expected.account;
    check(same, 'safekeeping', line);
  }

  private generalField(tag: string, value: string, line: number): void {
    const message = this.current(line);
    const first = this.messages[0];
    const later = first !== message;
    if (tag === '28E') {
      check(message.page === undefined, 'page', line);
      const page = pageMark(value);
      check(page, 'page', line);
      this.checkPageOrder(page, line);
      message.page = page;
      return;
    }
    const field = qualified(value);
    if (tag === '97A' && field?.qualifier === 'SAFE') {
      check(message.safekeeping === undefined, 'safekeeping', line);
      const account = safekeeping(field.rest);
      check(account, 'safekeeping', line);
      const same = first?.safekeeping?.bankCode === account.bankCode && first.safekeeping.account === account.account;
      check(!later || same, 'safekeeping', line, 'depotIncomplete');
      message.safekeeping = account;
    } else if ((tag === '98A' || tag === '98C') && field?.qualifier === 'STAT') {
      check(message.date === undefined, 'date', line);
      const date = swiftDate(tag, field.rest);
      check(date, 'date', line);
      check(!later || first?.date === date, 'date', line, 'depotIncomplete');
      message.date = date;
    } else if (tag === '17B' && field?.qualifier === 'ACTI') {
      check(message.active === undefined && (field.rest === 'Y' || field.rest === 'N'), 'genl', line);
      message.active = field.rest;
    }
  }

  private checkPageOrder(page: PageMark, line: number): void {
    const previous = this.messages.at(-2)?.page;
    const fits =
      previous === undefined ? page.number === 1 : previous.mark === 'MORE' && page.number === previous.number + 1 && page.mark !== 'ONLY';
    check(fits, 'page', line, 'depotIncomplete');
  }

  private holdingField(draft: Draft, tag: string, value: string, line: number): void {
    if (tag === '35B') {
      draft.security = once(draft.security, security(value), 'holding', line);
      return;
    }
    const field = qualified(value);
    if (tag === '93B' && field?.qualifier === 'AGGR') draft.quantity = once(draft.quantity, quantity(field.rest), 'quantity', line);
    else if ((tag === '90A' || tag === '90B') && field?.qualifier === 'MRKT')
      draft.price = once(draft.price, marketPrice(tag, field.rest), 'price', line);
    else if ((tag === '98A' || tag === '98C') && field?.qualifier === 'PRIC')
      draft.priceDate = once(draft.priceDate, swiftDate(tag, field.rest), 'date', line);
    else if (tag === '19A' && field?.qualifier === 'HOLD') draft.value = once(draft.value, swiftAmount(field.rest), 'value', line);
    else if (tag === '70E' && field?.qualifier === 'HOLD' && draft.acquisitionPrice === undefined) {
      const price = acquisitionPrice(field.rest);
      if (price) draft.acquisitionPrice = price;
    }
  }

  private totalField(tag: string, value: string, line: number): void {
    const field = qualified(value);
    if (tag === '19A' && field?.qualifier === 'HOLP') this.total = once(this.total, swiftAmount(field.rest), 'total', line);
  }
}

function positionOf(lines: readonly string[], endings: FrameEndings, rejection: Mt535Rejection): Mt535Position {
  return Object.freeze({
    line: rejection.line,
    lines: lines.length,
    expected: rejection.expected,
    found: lineClass(lines[rejection.line - 1]),
    previous: lineClass(lines[rejection.line - 2]),
    endings,
  });
}

export function parseMt535(text: string): Mt535Result {
  const { lines, endings, items } = mt535Lines(text);
  const builder = new StatementBuilder();
  try {
    for (const item of items) builder.item(item);
    return Object.freeze({ kind: 'parsed', statement: builder.finish(lines.length === 0 ? 0 : lines.length + 1) });
  } catch (error) {
    if (!(error instanceof Mt535Rejection)) throw error;
    return Object.freeze({ kind: 'rejected', reason: error.reason, position: positionOf(lines, endings, error) });
  }
}
