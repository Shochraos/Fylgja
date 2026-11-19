import { AccountType, FinTSClient, FinTSConfig, Message } from 'lib-fints';
import type { BankingInformation, FinTSTransport, Segment, Statement } from 'lib-fints';
import type { BookedBalance, Booking, ReadAccount, ReadResult, ReadWindow } from './types';

export const offlineUrl = 'https://synthetic-bank.invalid/fints';

type StatementOrder = 'HKKAZ' | 'HKCAZ';
type Identity = {
  iban?: string;
  accountNumber?: string;
  subAccountId?: string;
  bank?: { bankId: string; country: number };
};

type BalanceSegment = Segment & {
  account: Identity;
  currency: string;
  balance: { creditDebit: string; amount: { value: number; valueText?: string; currency: string }; date: Date; time?: Date };
};

type Header = Segment & { dialogId: string; msgNr: number; hbciVersion: number; messageLength: number };
type Trailer = Segment & { msgNr: number };
type Order = Segment & { account: Identity; allAccounts: boolean; from?: Date; to?: Date; continuationMark?: string };

export interface SyntheticProfile {
  readonly accountKey: string;
  readonly accountNumber: string;
  readonly subAccountId: string;
  readonly iban: string;
  readonly bankId: string;
  readonly systemId: string;
  readonly userId: string;
  readonly pin: string;
  readonly productId: string;
  readonly balanceTimeZone: 'UTC';
  readonly statementClosingSnapshotAt: string;
}

function requireValid(condition: unknown): asserts condition {
  if (!condition) {
    throw new Error('Invalid synthetic FinTS data');
  }
}

function isCalendarDate(value: string): boolean {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function calendarDate(value: unknown): string {
  requireValid(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && isCalendarDate(value) &&
    value >= '2000-01-01' && value <= '2099-12-31');
  return value;
}

function mt940BookingDate(monthDay: string | undefined, { from, to }: ReadWindow): string {
  requireValid(monthDay?.length === 4 && /^\d{4}$/.test(monthDay));
  const dateSuffix = `-${monthDay.slice(0, 2)}-${monthDay.slice(2)}`;
  const endYear = Number(to.slice(0, 4));
  let bookingDate: string | undefined;
  for (let year = Number(from.slice(0, 4)); year <= endYear; year++) {
    const candidate = `${year}${dateSuffix}`;
    if (candidate >= from && candidate <= to && isCalendarDate(candidate)) {
      requireValid(bookingDate === undefined);
      bookingDate = candidate;
    }
  }
  requireValid(bookingDate !== undefined);
  return bookingDate;
}

function euroMinor(value: string | undefined): bigint {
  const parts = value?.match(/^(-?)(\d{1,18})(?:\.(\d{0,2}))?$/);
  requireValid(parts?.[2]);
  const minor = BigInt(parts[2] + (parts[3] ?? '').padEnd(2, '0'));
  return parts[1] === '-' ? -minor : minor;
}

function hasIdentity(identity: Identity | undefined, profile: SyntheticProfile): boolean {
  if (!identity || (identity.iban && identity.iban !== profile.iban)) {
    return false;
  }
  const localMatch = identity.accountNumber === profile.accountNumber && identity.subAccountId === profile.subAccountId;
  if (identity.accountNumber !== undefined || identity.subAccountId !== undefined || identity.bank !== undefined) {
    return localMatch && identity.bank?.bankId === profile.bankId && identity.bank.country === 280;
  }
  return identity.iban === profile.iban;
}

function balanceFrom(segment: BalanceSegment, profile: SyntheticProfile): BookedBalance {
  const { account, currency, balance } = segment;
  requireValid(hasIdentity(account, profile) && currency === 'EUR' && balance.amount.currency === currency);
  requireValid(balance.creditDebit === 'C' || balance.creditDebit === 'D');
  requireValid(profile.balanceTimeZone === 'UTC' && balance.time instanceof Date && Number.isFinite(balance.time.getTime()));
  const magnitude = euroMinor(balance.amount.valueText);
  requireValid(magnitude >= 0n && balance.amount.value === Number(balance.amount.valueText));
  return {
    kind: 'booked',
    currency,
    amountMinor: balance.creditDebit === 'D' ? -magnitude : magnitude,
    observedAt: `${calendarDate(balance.date.toISOString().slice(0, 10))}T${balance.time.toISOString().slice(11)}`,
  };
}

function statementBalance(balance: Statement['openingBalance'] | undefined) {
  requireValid(balance?.currency === 'EUR');
  return { date: calendarDate(balance.dateText), amountMinor: euroMinor(balance.amountText) };
}

function statementPage(statement: Statement, order: StatementOrder, profile: SyntheticProfile) {
  const { account, transactionReference: reference } = statement;
  requireValid(account === profile.iban && reference && /^[A-Za-z0-9_-]{1,35}$/.test(reference));
  if (order === 'HKKAZ') {
    const sequence = statement.number?.match(/^(\d{1,5})\/(\d{1,5})$/);
    requireValid(sequence && Number(sequence[1]) > 0 && Number(sequence[2]) > 0);
    const page = Number(sequence[2]);
    const { openingBalance, closingBalance } = statement;
    requireValid(openingBalance?.type === (page === 1 ? '60F' : '60M') &&
      (closingBalance?.type === '62F' || closingBalance?.type === '62M'));
    return { reference, period: Number(sequence[1]), page, last: closingBalance.type === '62F' };
  }
  requireValid(statement.accountCurrency === 'EUR' &&
    statement.openingBalance?.type === 'OPBD' && statement.closingBalance?.type === 'CLBD');
  requireValid(statement.pagination && typeof statement.pagination.last === 'boolean' &&
    /^[1-9]\d{0,4}$/.test(statement.pagination.page) && /^[1-9]\d{0,4}$/.test(statement.pagination.period));
  return { reference, period: Number(statement.pagination.period), page: Number(statement.pagination.page), last: statement.pagination.last };
}

export function previousCalendarDate(value: string): string {
  const date = new Date(value);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function reconcileStatements(statements: Statement[], order: StatementOrder, profile: SyntheticProfile, window: ReadWindow) {
  const bookings: Booking[] = [];
  let previous: { page: ReturnType<typeof statementPage>; closing: ReturnType<typeof statementBalance> } | undefined;
  for (const statement of statements) {
    const page = statementPage(statement, order, profile);
    const opening = statementBalance(statement.openingBalance);
    const closing = statementBalance(statement.closingBalance);
    const continued = previous !== undefined && !previous.page.last;
    requireValid(closing.date >= window.from && closing.date <= window.to &&
      (continued ? opening.date <= closing.date : opening.date < closing.date));
    if (previous) {
      const prior = previous.page;
      requireValid(opening.date === previous.closing.date && opening.amountMinor === previous.closing.amountMinor);
      requireValid(continued
        ? page.period === prior.period && page.page === prior.page + 1 && page.reference === prior.reference
        : page.period === prior.period + 1 && page.page === 1 && page.reference !== prior.reference);
    } else {
      requireValid(page.page === 1 && opening.date === previousCalendarDate(window.from));
    }
    let running = opening.amountMinor;
    for (const entry of statement.transactions) {
      const bookingDate = order === 'HKKAZ' ? mt940BookingDate(entry.bookingMonthDay, window) : calendarDate(entry.bookingDateText);
      const valueDate = calendarDate(entry.valueDateText);
      requireValid(bookingDate >= window.from && bookingDate <= closing.date &&
        (continued ? bookingDate >= opening.date : bookingDate > opening.date));
      if (order === 'HKCAZ') {
        requireValid(entry.currency === 'EUR');
      } else if (entry.fundsCode) {
        requireValid(entry.fundsCode === 'R');
      }
      const description = entry.purpose || entry.bookingText;
      const amountMinor = euroMinor(entry.amountText);
      running += amountMinor;
      bookings.push({
        bookingDate, valueDate, entryStatus: 'booked', currency: 'EUR', amountMinor,
        ...(entry.bankReference ? { bankReference: entry.bankReference } : {}),
        ...(description ? { description } : {}),
      });
    }
    requireValid(running === closing.amountMinor);
    previous = { page, closing };
  }
  requireValid(previous?.page.last && previous.closing.date === window.to);
  return { bookings, closing: previous.closing };
}

function positiveVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 999;
}

export const camtFormat = 'urn:iso:std:iso:20022:tech:xsd:camt.052.001.08';

function sessionBinding(profile: SyntheticProfile): string {
  return new Bun.CryptoHasher('sha256').update(JSON.stringify([
    profile.accountKey, profile.iban, profile.bankId, profile.accountNumber, profile.subAccountId, profile.userId, profile.systemId,
  ])).digest('hex');
}

function projectSession(info: BankingInformation, profile: SyntheticProfile): string {
  const { bpd, upd, systemId } = info;
  requireValid(systemId === profile.systemId && bpd && upd && positiveVersion(bpd.version) && positiveVersion(upd.version));
  requireValid(bpd.url === offlineUrl && bpd.bankId === profile.bankId && bpd.countryCode === 280 && upd.usage === 0);
  const selected = upd.bankAccounts.filter(account => account.accountNumber === profile.accountNumber && account.subAccountId === profile.subAccountId);
  const account = selected[0];
  requireValid(selected.length === 1 && account && hasIdentity(account, profile) && account.iban === profile.iban &&
    account.customerId === profile.userId && account.currency === 'EUR');
  const supports = (id: string, version: number) => bpd.allowedTransactions.some(transaction =>
    transaction.transId === id && !transaction.tanRequired && transaction.versions.includes(version)) &&
    account.allowedTransactions?.some(transaction => transaction.transId === id);
  requireValid(supports('HKSAL', 6));
  const orders = [supports('HKKAZ', 6) ? 'HKKAZ' : '', supports('HKCAZ', 1) ? 'HKCAZ' : ''].filter(Boolean);
  requireValid(orders.length > 0);
  return JSON.stringify([2, sessionBinding(profile), bpd.version, upd.version, orders]);
}

function restoreSession(token: string, profile: SyntheticProfile): BankingInformation {
  requireValid(typeof token === 'string' && token.length <= 160);
  const data: unknown = JSON.parse(token);
  requireValid(Array.isArray(data) && data.length === 5);
  const [formatVersion, binding, bpdVersion, updVersion, orderNames] = data;
  requireValid(formatVersion === 2 && binding === sessionBinding(profile) &&
    positiveVersion(bpdVersion) && positiveVersion(updVersion));
  requireValid(Array.isArray(orderNames) && orderNames.length >= 1 && orderNames.length <= 2 &&
    orderNames.every(order => order === 'HKKAZ' || order === 'HKCAZ') && new Set(orderNames).size === orderNames.length);
  const orders: string[] = ['HKSAL', ...orderNames];
  const bank = { country: 280, bankId: profile.bankId };
  return {
    systemId: profile.systemId,
    bankMessages: [],
    bpd: {
      version: bpdVersion, countryCode: bank.country, bankId: bank.bankId, bankName: 'Synthetic bank',
      url: offlineUrl, maxTransactionsPerMessage: 1, supportedLanguages: [], supportedHbciVersions: [300],
      supportedTanMethods: [], availableTanMethodIds: [],
      allowedTransactions: orders.map(transId => ({
        transId, tanRequired: false, versions: [transId === 'HKCAZ' ? 1 : 6],
        ...(transId === 'HKCAZ' ? { params: { supportedCamtFormats: [camtFormat] } } : {}),
      })),
    },
    upd: {
      version: updVersion, usage: 0,
      bankAccounts: [{
        accountNumber: profile.accountNumber, subAccountId: profile.subAccountId, iban: profile.iban, bank,
        customerId: profile.userId, accountType: AccountType.CheckingAccount,
        currency: 'EUR', holder1: 'Synthetic', allowedTransactions: orders.map(transId => ({ transId, numSignatures: 1 })),
      }],
    },
  };
}

const challengeCodes = new Set([30, 3955, 3956, 3957]);
const authCodes = new Set([9340, 9942, 9930, 9941]);
const requestSegments = new Set(['HNHBK', 'HNHBS', 'HNSHK', 'HNSHA', 'HKIDN', 'HKVVB', 'HKSYN', 'HKEND', 'HKKAZ', 'HKCAZ', 'HKSAL']);
const maxMessageSize = 256 * 1024;
const maxPages = 16;

export function createOfflineReader(profile: SyntheticProfile, exchange: FinTSTransport): ReadAccount {
  return async (window, previousSession) => {
    let statementOrder: StatementOrder | undefined;
    let statementPages = 0;
    let awaitingContinuation: string | undefined;
    let balance: BookedBalance | undefined;
    let stopped: Exclude<ReadResult, { kind: 'complete' }> | undefined;
    const continuationMarks = new Set<string>();
    const transport: FinTSTransport = async (url, wire) => {
      requireValid(url === offlineUrl && wire.length <= maxMessageSize);
      const request = Message.decode(wire);
      requireValid(request.segments.every(segment => requestSegments.has(segment.header.segId)));
      const endsDialogue = request.findSegment('HKEND') !== undefined;
      const statementRequest = request.findSegment<Order>('HKKAZ') ?? request.findSegment<Order>('HKCAZ');
      const balanceRequest = request.findSegment<Order>('HKSAL');
      const order = statementRequest ?? balanceRequest;
      if (order) {
        requireValid(hasIdentity(order.account, profile) && order.allAccounts === false);
      }
      if (statementRequest) {
        requireValid(statementRequest.header.segId === statementOrder &&
          statementRequest.from?.toISOString().slice(0, 10) === window.from &&
          statementRequest.to?.toISOString().slice(0, 10) === window.to &&
          (statementRequest.continuationMark || undefined) === awaitingContinuation);
      }
      const reply = await exchange(url, wire);
      requireValid(typeof reply === 'string' && reply.length > 0 && reply.length <= maxMessageSize && reply.endsWith("'"));
      const response = Message.decode(reply);
      const header = response.findSegment<Header>('HNHBK');
      const trailer = response.findSegment<Trailer>('HNHBS');
      const requestHeader = request.findSegment<Header>('HNHBK');
      requireValid(header && trailer && requestHeader && response.segments[0] === header && response.segments.at(-1) === trailer &&
        header.messageLength === reply.length && header.hbciVersion === 300 && header.msgNr === requestHeader.msgNr && trailer.msgNr === header.msgNr &&
        /^[A-Za-z0-9]{1,30}$/.test(header.dialogId) && header.dialogId !== '0' &&
        (requestHeader.dialogId === '0' || header.dialogId === requestHeader.dialogId));
      const answers = response.getBankAnswers();
      if (answers.some(answer => authCodes.has(answer.code))) {
        stopped = { kind: 'failed', authRejected: true };
        throw new Error('FinTS login rejected');
      }
      if (answers.some(answer => challengeCodes.has(answer.code)) || response.findSegment('HITAN')) {
        stopped = { kind: 'actionRequired' };
        throw new Error('FinTS approval required');
      }
      const marks = answers.filter(answer => answer.code === 3040);
      requireValid(answers.every(answer => [10, endsDialogue ? 100 : 20, 3040].includes(answer.code)) &&
        (marks.length > 0 || answers.some(answer => answer.code === (endsDialogue ? 100 : 20))));
      if (statementRequest) {
        const responseId = statementOrder === 'HKCAZ' ? 'HICAZ' : 'HIKAZ';
        const portions = response.findAllSegments<Segment & { account?: Identity; camtDescriptor?: string; bookedTransactions?: string | string[] }>(responseId);
        const portion = portions[0];
        requireValid(portions.length === 1 && portion?.header.refSegNr === statementRequest.header.segNr);
        requireValid(statementOrder === 'HKKAZ'
          ? typeof portion.bookedTransactions === 'string' && portion.bookedTransactions.length > 0
          : hasIdentity(portion.account, profile) && portion.camtDescriptor === camtFormat &&
            Array.isArray(portion.bookedTransactions) && portion.bookedTransactions.length === 1 && portion.bookedTransactions[0]);
        statementPages++;
        awaitingContinuation = undefined;
        if (marks.length > 0) {
          const mark = marks[0]?.params?.[0];
          requireValid(marks.length === 1 && marks[0]?.params?.length === 1 && mark && /^[A-Za-z0-9_-]{1,35}$/.test(mark) &&
            continuationMarks.size < maxPages - 1 && !continuationMarks.has(mark));
          continuationMarks.add(mark);
          awaitingContinuation = mark;
        }
      } else {
        requireValid(marks.length === 0);
      }
      if (balanceRequest) {
        const segments = response.findAllSegments<BalanceSegment>('HISAL');
        requireValid(segments.length === 1 && segments[0]?.header.refSegNr === balanceRequest.header.segNr);
        balance = balanceFrom(segments[0], profile);
      }
      return reply;
    };

    try {
      requireValid(window.accountKey === profile.accountKey && typeof exchange === 'function');
      const from = calendarDate(window.from);
      const to = calendarDate(window.to);
      requireValid(from <= to);
      window = { accountKey: profile.accountKey, from, to };
      const config = previousSession === undefined
        ? FinTSConfig.forFirstTimeUse(profile.productId, '1', offlineUrl, profile.bankId, profile.userId, profile.pin)
        : FinTSConfig.fromBankingInformation(profile.productId, '1', restoreSession(previousSession, profile), profile.userId, profile.pin);
      const client = new FinTSClient(config, transport);
      if (previousSession === undefined) {
        const synchronized = await client.synchronize();
        requireValid(synchronized?.success && !synchronized.requiresTan);
        config.bankingInformation = restoreSession(projectSession(config.bankingInformation, profile), profile);
      }
      const account = config.bankingInformation.upd?.bankAccounts.find(candidate => hasIdentity(candidate, profile));
      requireValid(account && client.canGetAccountStatements(account) && client.canGetAccountBalance(account));
      statementOrder = config.isAccountTransactionSupported(account, 'HKCAZ') ? 'HKCAZ' : 'HKKAZ';
      const statementResponse = await client.getAccountStatements(account, new Date(from), new Date(to));
      requireValid(statementPages > 0 && !awaitingContinuation && statementResponse.success && !statementResponse.requiresTan &&
        statementResponse.statements?.length === statementPages);
      const { bookings, closing } = reconcileStatements(statementResponse.statements, statementOrder, profile, window);
      statementOrder = undefined;
      const balanceResponse = await client.getAccountBalance(account);
      requireValid(balanceResponse.success && !balanceResponse.requiresTan && balanceResponse.balance && balance &&
        balanceResponse.balance.currency === balance.currency);
      if (balance.observedAt === profile.statementClosingSnapshotAt && closing.date === profile.statementClosingSnapshotAt.slice(0, 10)) {
        requireValid(closing.amountMinor === balance.amountMinor);
      }
      return { kind: 'complete', bookings, balance, session: projectSession(config.bankingInformation, profile) };
    } catch {
      if (stopped) {
        return stopped;
      }
      if (statementOrder) {
        return { kind: 'incomplete' };
      }
      return { kind: 'failed', authRejected: false };
    }
  };
}
