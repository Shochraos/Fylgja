import { isCalendarDate } from './checks';
import { swiftDecimal } from './swift-decimal';
import type { DepotPrice } from './types';

export interface SwiftAmount {
  readonly currency: string;
  readonly value: string;
}

export interface Qualified {
  readonly qualifier: string;
  readonly rest: string;
}

export interface PageMark {
  readonly number: number;
  readonly mark: 'MORE' | 'LAST' | 'ONLY';
}

export interface Safekeeping {
  readonly bankCode: string;
  readonly account: string;
}

export interface Security {
  readonly isin?: string;
  readonly wkn?: string;
  readonly name?: string;
}

export interface Quantity {
  readonly value: string;
  readonly kind: 'units' | 'nominal';
}

const qualifiedPattern = /^:([A-Z0-9]{4})\/\/([\s\S]*)$/;
const pagePattern = /^(\d{1,5})\/(MORE|LAST|ONLY)$/;
const safekeepingPattern = /^(\d{8})\/([A-Za-z0-9]{1,35})$/;
const datePattern = /^(\d{4})(\d{2})(\d{2})$/;
const dateTimePattern = /^(\d{4})(\d{2})(\d{2})(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/;
const isinPattern = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const wknPattern = /^[A-Z0-9]{6}$/;
const otherIdentifier = /^\/[A-Z]{2}\//;
const controlCharacter = /\p{Cc}/u;
const quantityPattern = /^(UNIT|FAMT)\/(\d[\d,]*)$/;
const percentPattern = /^PRCT\/(N?\d[\d,]*)$/;
const pricePattern = /^(?:ACTU|DISC|PREM)\/([A-Z]{3})(N?\d[\d,]*)$/;
const amountPattern = /^(N?)([A-Z]{3})(\d[\d,]*)$/;
const acquisitionPattern = /^2(\d+(?:,\d*)?)\+([A-Z]{3})$/;

export function qualified(value: string): Qualified | undefined {
  const match = qualifiedPattern.exec(value);
  return match?.[1] === undefined ? undefined : { qualifier: match[1], rest: match[2] ?? '' };
}

export function pageMark(value: string): PageMark | undefined {
  const match = pagePattern.exec(value);
  if (!match?.[1]) return undefined;
  return { number: Number.parseInt(match[1], 10), mark: match[2] as PageMark['mark'] };
}

export function safekeeping(rest: string): Safekeeping | undefined {
  const match = safekeepingPattern.exec(rest);
  return match?.[1] && match[2] ? Object.freeze({ bankCode: match[1], account: match[2] }) : undefined;
}

export function swiftDate(tag: string, rest: string): string | undefined {
  const match = (tag === '98A' ? datePattern : dateTimePattern).exec(rest);
  if (!match) return undefined;
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  return isCalendarDate(date) ? date : undefined;
}

export function isValidIsin(code: string): boolean {
  if (!isinPattern.test(code)) return false;
  const digits = [...code].map((character) => Number.parseInt(character, 36).toString()).join('');
  let sum = 0;
  for (let offset = 0; offset < digits.length; offset++) {
    const digit = digits.charCodeAt(digits.length - 1 - offset) - 48;
    const weighted = offset % 2 === 1 ? digit * 2 : digit;
    sum += weighted > 9 ? weighted - 9 : weighted;
  }
  return sum % 10 === 0;
}

export function security(value: string): Security | undefined {
  const [first = '', ...others] = value.split('\n');
  const isin = first.startsWith('ISIN ') ? first.slice('ISIN '.length) : undefined;
  if (isin !== undefined && !isValidIsin(isin)) return undefined;
  const rest = isin === undefined ? [first, ...others] : others;
  let wkn: string | undefined;
  const names: string[] = [];
  for (const line of rest) {
    if (line.startsWith('/DE/')) {
      const code = line.slice('/DE/'.length);
      if (wkn !== undefined || !wknPattern.test(code)) return undefined;
      wkn = code;
    } else if (!otherIdentifier.test(line) && line.trim() !== '') {
      if (controlCharacter.test(line)) return undefined;
      names.push(line.trim());
    }
  }
  if (isin === undefined && wkn === undefined) return undefined;
  return Object.freeze({
    ...(isin === undefined ? {} : { isin }),
    ...(wkn === undefined ? {} : { wkn }),
    ...(names.length === 0 ? {} : { name: names.join(' ') }),
  });
}

export function quantity(rest: string): Quantity | undefined {
  const match = quantityPattern.exec(rest);
  const value = match?.[2] === undefined ? undefined : swiftDecimal(match[2]);
  if (value === undefined) return undefined;
  return Object.freeze({ value, kind: match?.[1] === 'FAMT' ? 'nominal' : 'units' });
}

export function marketPrice(tag: string, rest: string): DepotPrice | undefined {
  if (tag === '90A') {
    const percent = percentPattern.exec(rest);
    const value = percent?.[1] === undefined ? undefined : swiftDecimal(percent[1]);
    return value === undefined ? undefined : Object.freeze({ kind: 'percent', value });
  }
  const amount = pricePattern.exec(rest);
  const value = amount?.[2] === undefined ? undefined : swiftDecimal(amount[2]);
  return value === undefined || amount?.[1] === undefined ? undefined : Object.freeze({ kind: 'amount', value, currency: amount[1] });
}

export function swiftAmount(rest: string): SwiftAmount | undefined {
  const match = amountPattern.exec(rest);
  const value = match?.[3] === undefined ? undefined : swiftDecimal(`${match[1]}${match[3]}`);
  return value === undefined || match?.[2] === undefined ? undefined : Object.freeze({ currency: match[2], value });
}

export function acquisitionPrice(rest: string): SwiftAmount | undefined {
  for (const line of rest.split('\n')) {
    const match = acquisitionPattern.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      const value = swiftDecimal(match[1]);
      return value === undefined ? undefined : Object.freeze({ currency: match[2], value });
    }
  }
  return undefined;
}
