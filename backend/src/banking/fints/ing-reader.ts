import { AccountType, FinTSClient, FinTSConfig, Message } from 'lib-fints';
import type { BankAccount, FinTSTransport, Segment } from 'lib-fints';
import { accountDay, daysBefore, euroMinor, ingCamtFormat, isDate, reconcileIngStatements, requireValid } from './ing-statements';
import type { StatementOrder } from './ing-statements';
import { ingFinTsUrl } from './ing-transport';
import type { BookedBalance, ReadAccount, ReadResult } from './types';

export interface IngProfile {
  readonly accountKey: string;
  readonly iban: string;
  readonly productId: string;
  readonly userId: string;
  readonly pin: string;
}

type Identity = { iban?: string; accountNumber?: string; subAccountId?: string; bank?: { country: number; bankId: string } };
type SelectedAccount = Readonly<{ iban: string; accountNumber: string; subAccountId: string | undefined }>;
type Header = Segment & { dialogId: string; msgNr: number; hbciVersion: number; messageLength: number;
  refMsg?: { dialogId: string; msgNr: number } };
type Trailer = Segment & { msgNr: number };
type Order = Segment & { account?: Identity; allAccounts?: boolean; from?: Date; to?: Date; continuationMark?: string };
type Answer = { code: number; params?: string[] };
type Feedback = Segment & { answers: Answer[] };
type Synchronization = Segment & { systemId?: string };
type SepaAccount = Identity & { accountNumber: string; isSepaAccount: boolean };
type SepaReply = Segment & { sepaAccounts?: SepaAccount[] };
type StatementReply = Segment & { account?: Identity; camtDescriptor?: string; bookedTransactions?: string | string[] };
type BalanceReply = Segment & { account: Identity; currency: string; balance: {
  creditDebit: string; amount: { valueText?: string; currency: string }; date: Date;
} };
type Stop = Exclude<ReadResult, { kind: 'complete' }>;

const bankId = '50010517';
const country = 280;
const maxPages = 16;
const maxWireSize = 4 * 1024 * 1024;
const maxExchanges = 32;
const allowedSegments = new Set(['HNHBK', 'HNHBS', 'HNSHK', 'HNSHA', 'HKIDN', 'HKVVB', 'HKSYN', 'HKEND', 'HKSPA', 'HKKAZ', 'HKCAZ', 'HKSAL']);
const challengeCodes = new Set([30, 3955, 3956, 3957]);
const authCodes = new Set([9340, 9930, 9941, 9942]);
const infoCodes = new Set([10, 20, 100, 3050, 3060, 3920]);

function validateProfile(profile: IngProfile) {
  requireValid(typeof profile.accountKey === 'string' && profile.accountKey.trim().length > 0 && profile.accountKey.length <= 256 &&
    /^DE\d{2}50010517\d{10}$/.test(profile.iban) &&
    BigInt(profile.iban.slice(4) + '1314' + profile.iban.slice(2, 4)) % 97n === 1n &&
    typeof profile.productId === 'string' && /^[A-Za-z0-9_-]{1,25}$/.test(profile.productId) &&
    typeof profile.userId === 'string' && /^[\x20-\x7e\xa0-\xff]{1,30}$/.test(profile.userId) && profile.userId.trim() &&
    typeof profile.pin === 'string' && /^[\x20-\x7e\xa0-\xff]{1,128}$/.test(profile.pin) && profile.pin.trim());
}

function validSystemId(value: unknown): value is string {
  return typeof value === 'string' && value !== '0' && /^[\x21-\x7e]{1,30}$/.test(value);
}

function sessionBinding(profile: IngProfile, systemId: string): string {
  return new Bun.CryptoHasher('sha256').update(JSON.stringify([
    ingFinTsUrl, profile.accountKey, profile.iban, profile.userId, profile.productId, systemId,
  ])).digest('hex');
}

function savedSystemId(profile: IngProfile, session: string | undefined): string {
  if (session === undefined) return '0';
  requireValid(typeof session === 'string' && session.length <= 160);
  const token: unknown = JSON.parse(session);
  requireValid(Array.isArray(token) && token.length === 3 && token[0] === 1 && validSystemId(token[1]) &&
    token[2] === sessionBinding(profile, token[1]));
  return token[1];
}

function sameAccountNumber(a: string | undefined, b: string) {
  return a !== undefined && /^\d{1,10}$/.test(a) && /^\d{1,10}$/.test(b) && a.padStart(10, '0') === b.padStart(10, '0');
}

function matchesNational(identity: Identity, account: Pick<SelectedAccount, 'accountNumber' | 'subAccountId'>): boolean {
  return sameAccountNumber(identity.accountNumber, account.accountNumber) && (identity.subAccountId ?? '') === (account.subAccountId ?? '');
}

function matchesIdentity(identity: Identity | undefined, account: SelectedAccount): boolean {
  if (!identity || (identity.iban && identity.iban !== account.iban)) return false;
  if (identity.accountNumber !== undefined || identity.bank !== undefined || identity.subAccountId !== undefined) {
    return matchesNational(identity, account) && identity.bank?.bankId === bankId && identity.bank.country === country;
  }
  return identity.iban === account.iban;
}

function matchesStatementIdentity(identity: string, account: SelectedAccount, order: StatementOrder): boolean {
  if (identity === account.iban) return true;
  if (order !== 'HKKAZ' || account.subAccountId) return false;
  const national = identity.match(/^(\d{8})\/(\d{1,10})$/);
  return national?.[1] === bankId && sameAccountNumber(national[2], account.accountNumber);
}

function checkedMessage(wire: string) {
  requireValid(wire.length > 0 && wire.length <= maxWireSize && wire.endsWith("'"));
  const message = Message.decode(wire);
  const headers = message.findAllSegments<Header>('HNHBK');
  const trailers = message.findAllSegments<Trailer>('HNHBS');
  const header = headers[0];
  const trailer = trailers[0];
  requireValid(header && trailer && headers.length === 1 && trailers.length === 1 && message.segments[0] === header &&
    message.segments.at(-1) === trailer && header.hbciVersion === 300 && header.msgNr === trailer.msgNr &&
    header.messageLength === wire.length && header.dialogId.length > 0 && header.dialogId.length <= 30);
  return { message, header };
}

function bookedBalance(reply: BalanceReply, account: SelectedAccount, end: string, receivedAt: Date): BookedBalance {
  const { balance } = reply;
  requireValid(matchesIdentity(reply.account, account) && reply.currency === 'EUR' && balance?.amount.currency === 'EUR' &&
    (balance.creditDebit === 'C' || balance.creditDebit === 'D'));
  const bankDay = balance.date.toISOString().slice(0, 10);
  requireValid(isDate(bankDay) && bankDay >= end && bankDay <= accountDay(receivedAt));
  const minor = euroMinor(balance.amount.valueText);
  requireValid(minor >= 0n);
  return { kind: 'booked', amountMinor: balance.creditDebit === 'D' ? -minor : minor, currency: 'EUR', observedAt: receivedAt.toISOString() };
}

function getReadOrders(config: FinTSConfig, account: BankAccount, today: string, from: string) {
  const { bpd } = config.bankingInformation;
  function permission(id: string) {
    const matches = bpd?.allowedTransactions.filter(transaction => transaction.transId === id);
    if (matches?.length !== 1 || !config.isAccountTransactionSupported(account, id) || !config.getMaxSupportedTransactionVersion(id)) return;
    return matches[0];
  }
  const balance = permission('HKSAL');
  const camt = permission('HKCAZ');
  const mt940 = permission('HKKAZ');
  const camtSupported = camt && (camt.params as { supportedCamtFormats?: string[] } | undefined)?.supportedCamtFormats?.includes(ingCamtFormat);
  const statementOrder: StatementOrder | undefined = camtSupported && !camt.tanRequired ? 'HKCAZ' : mt940 ? 'HKKAZ' : camtSupported ? 'HKCAZ' : undefined;
  const selected = statementOrder === 'HKCAZ' ? camt : statementOrder === 'HKKAZ' ? mt940 : undefined;
  requireValid(balance && selected && statementOrder);
  const limit = (selected.params as { maxDays?: number } | undefined)?.maxDays;
  requireValid(typeof limit === 'number' && Number.isInteger(limit) && limit > 0 && from >= daysBefore(today, Math.min(limit, 90)));
  return { statementOrder, tanRequired: balance.tanRequired || selected.tanRequired };
}

function matchesCheckingAccount(candidate: BankAccount, account: SelectedAccount): boolean {
  return candidate.iban === account.iban && candidate.accountType === AccountType.CheckingAccount &&
    candidate.currency === 'EUR' && matchesIdentity(candidate, account);
}

function verifyDiscovery(response: Message, order: Order | undefined, config: FinTSConfig | undefined, account: SelectedAccount | undefined) {
  for (const reply of response.findAllSegments<SepaReply>('HISPA')) {
    requireValid(order?.header.segId === 'HKSPA' && reply.header.refSegNr === order.header.segNr &&
      reply.header.version === order.header.version);
    if (!account || !config) continue;
    for (const sepa of reply.sepaAccounts ?? []) {
      const resolved = config.matchBankAccount(sepa);
      if (sepa.iban === account.iban || (resolved && matchesNational(resolved, account))) {
        requireValid(sepa.isSepaAccount && sepa.iban === account.iban && matchesIdentity(sepa, account));
      }
    }
  }
}

export function createIngReader(profile: IngProfile, exchange: FinTSTransport, clock: () => Date = () => new Date()): ReadAccount {
  profile = { ...profile };
  return async (window, previousSession) => {
    let phase: 'setup' | 'statement' | 'balance' = 'setup';
    let stopped: Stop | undefined;
    let account: SelectedAccount | undefined;
    let config: FinTSConfig | undefined;
    let statementOrder: StatementOrder | undefined;
    let balance: BookedBalance | undefined;
    let statementParts = 0;
    let exchanges = 0;
    let continuationMark: string | undefined;
    let statementFinished = false;
    const seenMarks = new Set<string>();
    const transport: FinTSTransport = async (url, wire) => {
      requireValid(url === ingFinTsUrl && ++exchanges <= maxExchanges);
      const { message: request, header: requestHeader } = checkedMessage(wire);
      requireValid(request.segments.every(segment => allowedSegments.has(segment.header.segId)) &&
        request.findAllSegments('HNSHK').length === 1 && request.findAllSegments('HNSHA').length === 1);
      const orders = request.segments.filter(segment => ['HKKAZ', 'HKCAZ', 'HKSAL', 'HKSPA'].includes(segment.header.segId)) as Order[];
      const order = orders[0];
      requireValid(orders.length <= 1);
      const initializes = !!request.findSegment('HKIDN');
      const ends = !!request.findSegment('HKEND');
      requireValid([initializes, ends, !!order].filter(Boolean).length === 1);
      const statement = order?.header.segId === 'HKCAZ' || order?.header.segId === 'HKKAZ';
      const requestsBalance = order?.header.segId === 'HKSAL';
      if (statement || requestsBalance) {
        const selected = account;
        requireValid(order && selected && config && matchesIdentity(order.account, selected) && order.allAccounts === false);
        const current = config.bankingInformation.upd?.bankAccounts.filter(candidate => matchesNational(candidate, selected));
        requireValid(current?.length === 1 && current[0] && matchesCheckingAccount(current[0], selected));
      }
      if (statement) {
        requireValid(phase === 'statement' && order?.header.segId === statementOrder && !statementFinished &&
          (order.continuationMark || undefined) === continuationMark &&
          order.from?.toISOString().slice(0, 10) === window.from && order.to?.toISOString().slice(0, 10) === window.to);
      }
      if (requestsBalance) requireValid(phase === 'balance' && !balance && !order?.continuationMark);

      const reply = await exchange(ingFinTsUrl, wire);
      const { message: response, header } = checkedMessage(reply);
      requireValid(header.msgNr === requestHeader.msgNr && (requestHeader.dialogId === '0' || header.dialogId === requestHeader.dialogId) &&
        (!header.refMsg || (header.refMsg.msgNr === requestHeader.msgNr && header.refMsg.dialogId === requestHeader.dialogId)));
      const general = response.findAllSegments<Feedback>('HIRMG');
      const segmentFeedback = response.findAllSegments<Feedback>('HIRMS');
      const challenges = response.findAllSegments('HITAN');
      const refersToRequest = (segment: Segment) => request.segments.some(sent => sent.header.segNr === segment.header.refSegNr);
      requireValid(general.length <= 1 && segmentFeedback.every(refersToRequest) && challenges.length <= 1 &&
        challenges.every(challenge => challenge.header.refSegNr === undefined || refersToRequest(challenge)));
      const synchronizations = response.findAllSegments<Synchronization>('HISYN');
      const synchronizationRequest = request.findSegment('HKSYN');
      const synchronization = synchronizations[0];
      requireValid(!synchronization || (initializes && synchronizationRequest && synchronizations.length === 1 &&
        validSystemId(synchronization.systemId) && (synchronization.header.refSegNr === undefined ||
          synchronization.header.refSegNr === synchronizationRequest.header.segNr)));
      verifyDiscovery(response, order, config, account);
      const answers = response.getBankAnswers();
      if (answers.some(answer => authCodes.has(answer.code))) {
        stopped = { kind: 'failed', authRejected: true };
        throw new Error('ING FinTS login rejected');
      }
      if (answers.some(answer => challengeCodes.has(answer.code)) || challenges.length > 0) {
        stopped = { kind: 'actionRequired' };
        throw new Error('ING FinTS approval required');
      }
      if (initializes && answers.some(answer => answer.code >= 9000)) {
        stopped = { kind: 'failed', authRejected: true };
        throw new Error('ING FinTS initialization refused');
      }
      requireValid(header.dialogId !== '0');
      if (synchronizationRequest) requireValid(synchronization);
      const orderFeedback = order ? segmentFeedback.filter(segment => segment.header.refSegNr === order.header.segNr).flatMap(segment => segment.answers) : [];
      const marks = orderFeedback.filter(answer => answer.code === 3040);
      requireValid(answers.length > 0 && answers.every(answer => infoCodes.has(answer.code) || (statement && answer.code === 3040)) &&
        answers.filter(answer => answer.code === 3040).length === marks.length);
      const messageSuccess = general.some(segment => segment.answers.some(answer => answer.code === 20));
      const orderSuccess = orderFeedback.some(answer => answer.code === 20) || (segmentFeedback.length === 0 && messageSuccess);
      if (statement) {
        requireValid(order && account && (marks.length === 1 || (marks.length === 0 && orderSuccess)));
        const responseId = statementOrder === 'HKCAZ' ? 'HICAZ' : 'HIKAZ';
        const portions = response.findAllSegments<StatementReply>(responseId);
        requireValid(portions.length > 0);
        for (const portion of portions) {
          requireValid(portion.header.refSegNr === order.header.segNr && portion.header.version === order.header.version);
          if (statementOrder === 'HKCAZ') {
            requireValid(matchesIdentity(portion.account, account) && portion.camtDescriptor === ingCamtFormat &&
              Array.isArray(portion.bookedTransactions) && portion.bookedTransactions.length > 0 && portion.bookedTransactions.every(Boolean));
            statementParts += portion.bookedTransactions.length;
          } else {
            requireValid(typeof portion.bookedTransactions === 'string' && portion.bookedTransactions.length > 0);
            statementParts++;
          }
          requireValid(statementParts <= maxPages);
        }
        if (marks.length === 1) {
          const mark = marks[0]?.params?.[0];
          requireValid(marks[0]?.params?.length === 1 && mark && /^[\x20-\x7e\xa0-\xff]{1,35}$/.test(mark) &&
            seenMarks.size < maxPages - 1 && !seenMarks.has(mark));
          seenMarks.add(mark);
          continuationMark = mark;
        } else {
          continuationMark = undefined;
          statementFinished = true;
        }
      } else if (requestsBalance) {
        const replies = response.findAllSegments<BalanceReply>('HISAL');
        const selected = replies[0];
        requireValid(account && order && orderSuccess && replies.length === 1 && selected?.header.refSegNr === order.header.segNr &&
          selected.header.version === order.header.version);
        balance = bookedBalance(selected, account, window.to, clock());
      } else if (ends) {
        requireValid(answers.some(answer => answer.code === 100));
      } else {
        requireValid(answers.some(answer => answer.code === 20));
      }
      return reply;
    };

    try {
      validateProfile(profile);
      const today = accountDay(clock());
      const { accountKey, from, to } = window;
      requireValid(accountKey === profile.accountKey && isDate(from) && isDate(to) && from <= to && to < today && from >= daysBefore(today, 90));
      window = { accountKey, from, to };
      const restored = savedSystemId(profile, previousSession);
      config = FinTSConfig.forFirstTimeUse(profile.productId, '1', ingFinTsUrl, bankId, profile.userId, profile.pin);
      config.bankingInformation.systemId = restored;
      const client = new FinTSClient(config, transport);
      const sync = await client.synchronize();
      requireValid(sync?.success && !sync.requiresTan);
      const { bpd, upd, systemId } = config.bankingInformation;
      requireValid(bpd?.bankId === bankId && bpd.countryCode === country && bpd.supportedHbciVersions.includes(300) && upd &&
        validSystemId(systemId) && (restored === '0' || restored === systemId));
      bpd.url = ingFinTsUrl;
      const matches = upd.bankAccounts.filter(candidate => candidate.iban === profile.iban);
      const sdkAccount = matches[0];
      requireValid(matches.length === 1 && sdkAccount && sameAccountNumber(sdkAccount.accountNumber, profile.iban.slice(-10)));
      const selected: SelectedAccount = { iban: profile.iban, accountNumber: sdkAccount.accountNumber, subAccountId: sdkAccount.subAccountId };
      requireValid(matchesCheckingAccount(sdkAccount, selected) &&
        upd.bankAccounts.filter(candidate => matchesNational(candidate, selected)).length === 1);
      account = selected;
      const orders = getReadOrders(config, sdkAccount, today, from);
      if (orders.tanRequired) return { kind: 'actionRequired' };
      if (orders.statementOrder === 'HKCAZ') {
        const capabilities = bpd.allowedTransactions.find(transaction => transaction.transId === 'HKCAZ');
        requireValid(capabilities && typeof capabilities.params === 'object' && capabilities.params !== null);
        capabilities.params = { ...capabilities.params, supportedCamtFormats: [ingCamtFormat] };
      }
      phase = 'statement';
      const format = orders.statementOrder;
      statementOrder = format;
      const statement = await client.getAccountStatements(sdkAccount, new Date(from), new Date(to), format === 'HKCAZ');
      requireValid(statement.success && !statement.requiresTan && statementFinished && !continuationMark && statementParts > 0 &&
        statement.statements && statement.statements.length >= statementParts);
      const bookings = reconcileIngStatements(statement.statements, format, window, identity => matchesStatementIdentity(identity, selected, format));
      phase = 'balance';
      const result = await client.getAccountBalance(sdkAccount);
      requireValid(result.success && !result.requiresTan && result.balance && balance && config.bankingInformation.systemId === systemId);
      return { kind: 'complete', bookings, balance, session: JSON.stringify([1, systemId, sessionBinding(profile, systemId)]) };
    } catch {
      return stopped ?? (phase === 'statement' ? { kind: 'incomplete' } : { kind: 'failed', authRejected: false });
    }
  };
}
