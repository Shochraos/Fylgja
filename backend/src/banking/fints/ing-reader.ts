import type { BankAccount, FinTSTransport, Segment } from 'lib-fints';
import { AccountType, Dialog, FinTSClient, FinTSConfig, Message } from 'lib-fints';
import {
  accountDay,
  daysBefore,
  euroMinor,
  failureDetail,
  failureReason,
  isAuthCode,
  isChallengeCode,
  isIngDate,
  isRecord,
  isUnknownArray,
  type MismatchDetail,
  requireValid,
  ValidationError,
} from './checks';
import { type FailureOrigin, type FailurePhase, type FrameSummary, failureSource, frameSummary, type StageSource } from './failure-stage';
import type { StatementOrder } from './ing-statements';
import { ingCamtFormat, reconcileIngStatements } from './ing-statements';
import { ingFinTsUrl, isUnreadableIngBody } from './ing-transport';
import type { BookedBalance, FailureReason, ReadAccount, ReadWindow } from './types';

export interface IngProfile {
  readonly accountKey: string;
  readonly iban: string;
  readonly productId: string;
  readonly userId: string;
  readonly pin: string;
}

export type { FailurePhase, FrameSummary, MismatchDetail, StageSource };

export interface SegmentSummary {
  readonly id: string;
  readonly nr: number | null;
  readonly ref?: number;
  readonly codes?: readonly number[];
}

export interface ReferenceSummary {
  readonly messageNumber: boolean;
  readonly dialog: boolean;
}

export interface HeaderSummary {
  readonly messageNumber: boolean;
  readonly dialog: boolean;
  readonly reference: 'absent' | ReferenceSummary;
}

export type DiagnosticEvent =
  | {
      readonly kind: 'exchange';
      readonly index: number;
      readonly sent: readonly SegmentSummary[];
      readonly reply: readonly SegmentSummary[];
      readonly header: HeaderSummary;
      readonly transport?: 'unreadable' | 'failed';
    }
  | AccountSummary
  | { readonly kind: 'failure'; readonly reason: FailureReason; readonly detail: MismatchDetail }
  | { readonly kind: 'stage'; readonly phase: FailurePhase; readonly source: StageSource }
  | FrameSummary;

export interface AccountSummary {
  readonly kind: 'account';
  readonly type: `${AccountType}` | 'absent';
  readonly typeRule: 'ok' | 'unsupported';
  readonly iban: 'ok' | 'mismatch' | 'absent';
  readonly currency: 'EUR' | 'other' | 'absent';
  readonly bank: 'ok' | 'mismatch' | 'absent';
  readonly national: 'ok' | 'mismatch';
  readonly orders: 'ok' | 'missing';
}

export type Diagnostics = (event: DiagnosticEvent) => void;

type SelectedAccount = Readonly<{ iban: string; accountNumber: string; subAccountId: string | undefined }>;

export const ingBankCode = '50010517';
const country = 280;
const maxPages = 16;
const maxWireSize = 4 * 1024 * 1024;
const maxExchanges = 32;
const readOrderIds = ['HKKAZ', 'HKCAZ', 'HKSAL', 'HKSPA'];
const allowedSegments = new Set(['HNHBK', 'HNHBS', 'HNSHK', 'HNSHA', 'HKIDN', 'HKVVB', 'HKSYN', 'HKEND', ...readOrderIds]);
const infoCodes = new Set([10, 20, 100, 3050, 3060, 3920]);

export function isValidIngSettings({ accountKey, iban, productId }: Pick<IngProfile, 'accountKey' | 'iban' | 'productId'>): boolean {
  return (
    typeof accountKey === 'string' &&
    accountKey.trim().length > 0 &&
    accountKey.length <= 256 &&
    typeof iban === 'string' &&
    /^DE\d{2}50010517\d{10}$/.test(iban) &&
    BigInt(`${iban.slice(4)}1314${iban.slice(2, 4)}`) % 97n === 1n &&
    typeof productId === 'string' &&
    /^[A-Za-z0-9_-]{1,25}$/.test(productId)
  );
}

function validateProfile(profile: IngProfile) {
  const { userId, pin } = profile;
  requireValid(isValidIngSettings(profile), 'invalidProfile');
  requireValid(typeof userId === 'string' && /^[\x20-\x7e\xa0-\xff]{1,30}$/.test(userId) && userId.trim(), 'invalidProfile');
  requireValid(typeof pin === 'string' && /^[\x20-\x7e\xa0-\xff]{1,128}$/.test(pin) && pin.trim(), 'invalidProfile');
}

function validateWindow({ accountKey, from, to }: ReadWindow, profile: IngProfile, today: string) {
  requireValid(accountKey === profile.accountKey, 'invalidWindow');
  requireValid(isIngDate(from) && isIngDate(to), 'invalidWindow');
  requireValid(from <= to && to < today, 'invalidWindow');
  requireValid(from >= daysBefore(today, 90), 'lookbackExceeded');
}

function validSystemId(value: unknown): value is string {
  return typeof value === 'string' && value !== '0' && /^[\x21-\x7e]{1,30}$/.test(value);
}

function sessionBinding(profile: IngProfile, systemId: string): string {
  return new Bun.CryptoHasher('sha256')
    .update(JSON.stringify([ingFinTsUrl, profile.accountKey, profile.iban, profile.userId, profile.productId, systemId]))
    .digest('hex');
}

function savedSystemId(profile: IngProfile, session: unknown): string {
  if (session === undefined) return '0';
  requireValid(typeof session === 'string' && session.length <= 160, 'invalidSession');
  let token: unknown;
  try {
    token = JSON.parse(session);
  } catch {
    throw new ValidationError('invalidSession');
  }
  requireValid(isUnknownArray(token) && token.length === 3 && token[0] === 1, 'invalidSession');
  const systemId = token[1];
  requireValid(validSystemId(systemId), 'invalidSession');
  requireValid(token[2] === sessionBinding(profile, systemId), 'invalidSession');
  return systemId;
}

function sameAccountNumber(a: unknown, b: string): a is string {
  return typeof a === 'string' && /^\d{1,10}$/.test(a) && /^\d{1,10}$/.test(b) && a.padStart(10, '0') === b.padStart(10, '0');
}

function matchesNational(identity: unknown, account: SelectedAccount): boolean {
  return (
    isRecord(identity) &&
    sameAccountNumber(identity.accountNumber, account.accountNumber) &&
    (identity.subAccountId ?? '') === (account.subAccountId ?? '')
  );
}

function matchesBank(bank: unknown): boolean {
  return isRecord(bank) && bank.bankId === ingBankCode && bank.country === country;
}

function matchesIdentity(identity: unknown, account: SelectedAccount): boolean {
  if (!isRecord(identity) || (identity.iban && identity.iban !== account.iban)) return false;
  const { accountNumber, bank, subAccountId } = identity;
  if (accountNumber !== undefined || bank !== undefined || subAccountId !== undefined) {
    return matchesNational(identity, account) && matchesBank(bank);
  }
  return identity.iban === account.iban;
}

function matchesStatementIdentity(identity: string, account: SelectedAccount, order: StatementOrder): boolean {
  if (identity === account.iban) return true;
  if (order !== 'HKKAZ' || account.subAccountId) return false;
  const national = identity.match(/^(\d{8})\/(\d{1,10})$/);
  return national?.[1] === ingBankCode && sameAccountNumber(national[2], account.accountNumber);
}

function decodedMessage(wire: unknown, reason: FailureReason, sdk: SdkCall) {
  requireValid(typeof wire === 'string' && wire.length > 0 && wire.length <= maxWireSize && wire.endsWith("'"), reason);
  try {
    return { message: sdk(() => Message.decode(wire)), length: wire.length };
  } catch {
    throw new ValidationError(reason);
  }
}

function checkedEnvelope({ message, length }: ReturnType<typeof decodedMessage>, reason: FailureReason, sdk: SdkCall) {
  const headers = sdk(() => message.findAllSegments('HNHBK'));
  const trailers = sdk(() => message.findAllSegments('HNHBS'));
  const header: unknown = headers[0];
  const trailer: unknown = trailers[0];
  requireValid(isRecord(header) && headers.length === 1 && message.segments[0] === header, reason);
  requireValid(isRecord(trailer) && trailers.length === 1 && message.segments.at(-1) === trailer, reason);
  const { dialogId, msgNr, refMsg } = header;
  requireValid(header.hbciVersion === 300 && header.messageLength === length, reason);
  requireValid(typeof msgNr === 'number' && Number.isInteger(msgNr) && msgNr === trailer.msgNr, reason);
  requireValid(typeof dialogId === 'string' && dialogId.length > 0 && dialogId.length <= 30, reason);
  requireValid(refMsg === undefined || isRecord(refMsg), reason);
  return { message, dialogId, msgNr, refMsg };
}

function checkedMessage(wire: unknown, reason: FailureReason, sdk: SdkCall) {
  return checkedEnvelope(decodedMessage(wire, reason, sdk), reason, sdk);
}

function dateDay(value: unknown): string | undefined {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : undefined;
}

function bookedBalance(reply: unknown, account: SelectedAccount, end: string, receivedAt: Date): BookedBalance {
  requireValid(isRecord(reply) && matchesIdentity(reply.account, account), 'balanceInvalid');
  const { balance } = reply;
  requireValid(isRecord(balance) && isRecord(balance.amount), 'balanceInvalid');
  requireValid(reply.currency === 'EUR' && balance.amount.currency === 'EUR', 'balanceInvalid');
  const { creditDebit } = balance;
  requireValid(creditDebit === 'C' || creditDebit === 'D', 'balanceInvalid');
  const bankDay = dateDay(balance.date);
  requireValid(isIngDate(bankDay) && bankDay <= accountDay(receivedAt), 'balanceInvalid');
  requireValid(bankDay >= end, 'balanceBeforeWindowEnd');
  const minor = euroMinor(balance.amount.valueText, 'balanceInvalid');
  requireValid(minor >= 0n, 'balanceInvalid');
  return { kind: 'booked', amountMinor: creditDebit === 'D' ? -minor : minor, currency: 'EUR', observedAt: receivedAt.toISOString() };
}

type SdkCall = <T>(call: () => T) => T;
const untracked: SdkCall = (call) => call();

function checkedBankParameters(config: FinTSConfig) {
  const { bpd } = config.bankingInformation;
  requireValid(bpd && bpd.bankId === ingBankCode && bpd.countryCode === country, 'replyMalformed');
  requireValid(isUnknownArray(bpd.supportedHbciVersions) && bpd.supportedHbciVersions.includes(300), 'replyMalformed');
  return bpd;
}

function awaitsSepaDiscovery(config: FinTSConfig, iban: string, sdk: SdkCall): boolean {
  const accounts: unknown = config.bankingInformation.upd?.bankAccounts;
  if (!isUnknownArray(accounts) || !sdk(() => config.isTransactionSupported('HKSPA'))) return false;
  const listed = accounts.filter(isRecord);
  return (
    !listed.some((candidate) => candidate.iban === iban) &&
    listed.some((candidate) => !candidate.iban && candidate.isSepaAccount === undefined)
  );
}

function bankPermission(config: FinTSConfig, id: string, sdk: SdkCall, account?: BankAccount) {
  const transactions = config.bankingInformation.bpd?.allowedTransactions;
  if (!isUnknownArray(transactions)) return;
  const matches = transactions.filter((transaction) => isRecord(transaction) && transaction.transId === id);
  const transaction = matches[0];
  if (matches.length !== 1 || !transaction || typeof transaction.tanRequired !== 'boolean') return;
  if (account && !sdk(() => config.isAccountTransactionSupported(account, id))) return;
  if (!sdk(() => config.getMaxSupportedTransactionVersion(id))) return;
  return transaction;
}

function getReadOrders(config: FinTSConfig, account: BankAccount, today: string, from: string, sdk: SdkCall) {
  const { bpd } = config.bankingInformation;
  const transactions = bpd?.allowedTransactions;
  requireValid(isUnknownArray(transactions), 'ordersUnavailable');
  const permission = (id: string) => bankPermission(config, id, sdk, account);
  const balance = permission('HKSAL');
  const camt = permission('HKCAZ');
  const mt940 = permission('HKKAZ');
  const params: unknown = camt?.params;
  const camtFormats = isRecord(params) ? params.supportedCamtFormats : undefined;
  const camtSupported = camt && isUnknownArray(camtFormats) && camtFormats.includes(ingCamtFormat);
  const useCamt = camtSupported && (!camt.tanRequired || !mt940);
  const selected = useCamt ? camt : mt940;
  requireValid(balance && selected, 'ordersUnavailable');
  const statementOrder: StatementOrder = useCamt ? 'HKCAZ' : 'HKKAZ';
  const limits: unknown = selected.params;
  const limit = isRecord(limits) ? limits.maxDays : undefined;
  requireValid(typeof limit === 'number' && Number.isInteger(limit) && limit > 0, 'ordersUnavailable');
  requireValid(from >= daysBefore(today, Math.min(limit, 90)), 'lookbackExceeded');
  return { statementOrder, tanRequired: balance.tanRequired || selected.tanRequired };
}

const accountTypes: readonly unknown[] = Object.values(AccountType);
const isAccountType = (value: unknown): value is `${AccountType}` => accountTypes.includes(value);
export const ingCurrency = 'EUR';

function matchesIban(iban: unknown, account: SelectedAccount): boolean {
  return iban === account.iban;
}

function isCodeBetween(code: unknown, min: number, max: number): boolean {
  return typeof code === 'number' && Number.isInteger(code) && code >= min && code <= max;
}

function listsReadOrders(config: FinTSConfig, candidate: Record<string, unknown>, sdk: SdkCall): boolean {
  const listed = config.bankingInformation.upd?.bankAccounts.find((entry) => entry === candidate);
  const permits = (id: string) => !!listed && sdk(() => config.isAccountTransactionSupported(listed, id));
  return permits('HKSAL') && (permits('HKKAZ') || permits('HKCAZ'));
}

function accountTypeSource(candidate: Record<string, unknown>): 'label' | 'unstated' | 'code' {
  if (!Object.hasOwn(candidate, 'accountTypeCode')) return 'label';
  return candidate.accountTypeCode === undefined ? 'unstated' : 'code';
}

function hasSupportedAccountCode(config: FinTSConfig, candidate: Record<string, unknown>, sdk: SdkCall): boolean {
  const code = candidate.accountTypeCode;
  if (isCodeBetween(code, 1, 9)) return true;
  return isCodeBetween(code, 10, 19) && listsReadOrders(config, candidate, sdk);
}

function hasSupportedAccountType(config: FinTSConfig, candidate: Record<string, unknown>, sdk: SdkCall): boolean {
  switch (accountTypeSource(candidate)) {
    case 'label':
      return candidate.accountType === AccountType.CheckingAccount;
    case 'unstated':
      return listsReadOrders(config, candidate, sdk);
    case 'code':
      return hasSupportedAccountCode(config, candidate, sdk);
  }
}

export function matchesSupportedAccount(
  candidate: unknown,
  account: SelectedAccount,
  config: FinTSConfig,
  sdk: SdkCall = untracked,
): boolean {
  return (
    isRecord(candidate) &&
    matchesIban(candidate.iban, account) &&
    candidate.currency === ingCurrency &&
    matchesIdentity(candidate, account) &&
    hasSupportedAccountType(config, candidate, sdk)
  );
}

export function summarizeAccount(
  candidate: unknown,
  account: SelectedAccount,
  config: FinTSConfig,
  sdk: SdkCall = untracked,
): AccountSummary {
  const fields: Record<string, unknown> = isRecord(candidate) ? candidate : {};
  const { accountType, iban, currency, bank } = fields;
  return Object.freeze({
    kind: 'account',
    type: accountTypeSource(fields) !== 'unstated' && isAccountType(accountType) ? accountType : 'absent',
    typeRule: hasSupportedAccountType(config, fields, sdk) ? 'ok' : 'unsupported',
    iban: iban === undefined ? 'absent' : matchesIban(iban, account) ? 'ok' : 'mismatch',
    currency: currency === undefined ? 'absent' : currency === ingCurrency ? ingCurrency : 'other',
    bank: bank === undefined ? 'absent' : matchesBank(bank) ? 'ok' : 'mismatch',
    national: matchesNational(candidate, account) ? 'ok' : 'mismatch',
    orders: isRecord(candidate) && listsReadOrders(config, candidate, sdk) ? 'ok' : 'missing',
  });
}

function segmentFields(segment: unknown, reason: FailureReason): Record<string, unknown> {
  requireValid(isRecord(segment), reason);
  return segment;
}

function checkOrderReply(reply: Segment, order: Segment | undefined, expectedOrder: string) {
  requireValid(order?.header.segId === expectedOrder, 'replyUncorrelated', 'orderReplyMissing');
  requireValid(
    reply.header.refSegNr === order.header.segNr && reply.header.version === order.header.version,
    'replyUncorrelated',
    'orderReplyReference',
  );
}

function verifySepaRows(reply: Segment, config: FinTSConfig, account: SelectedAccount, sdk: SdkCall) {
  const { sepaAccounts } = segmentFields(reply, 'replyMalformed');
  if (sepaAccounts === undefined) return;
  requireValid(isUnknownArray(sepaAccounts), 'replyMalformed');
  for (const sepa of sepaAccounts) {
    requireValid(isRecord(sepa), 'replyMalformed');
    const { accountNumber, subAccountId } = sepa;
    requireValid(typeof accountNumber === 'string', 'replyMalformed');
    requireValid(subAccountId === undefined || typeof subAccountId === 'string', 'replyMalformed');
    const resolved = sdk(() => config.matchBankAccount({ accountNumber, ...(subAccountId === undefined ? {} : { subAccountId }) }));
    if (sepa.iban === account.iban || (resolved && matchesNational(resolved, account))) {
      requireValid(sepa.isSepaAccount === true && sepa.iban === account.iban && matchesIdentity(sepa, account), 'accountNotFound');
    }
  }
}

function verifyDiscovery(
  response: Message,
  order: Segment | undefined,
  config: FinTSConfig | undefined,
  account: SelectedAccount | undefined,
  unverified: Segment[],
  sdk: SdkCall,
) {
  for (const reply of sdk(() => response.findAllSegments('HISPA'))) {
    checkOrderReply(reply, order, 'HKSPA');
    if (account && config) verifySepaRows(reply, config, account, sdk);
    else unverified.push(reply);
  }
}

function isFeedbackAnswer(answer: unknown): answer is { code: number; params?: unknown } {
  return isRecord(answer) && typeof answer.code === 'number' && Number.isInteger(answer.code);
}

function feedbackAnswers(segment: unknown) {
  if (!isRecord(segment) || !isUnknownArray(segment.answers)) return { answers: [], malformed: true };
  const answers = segment.answers.filter(isFeedbackAnswer);
  return { answers, malformed: answers.length !== segment.answers.length };
}

function boundedInteger(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

function wireId(segment: Segment): unknown {
  const fields: unknown = segment;
  return isRecord(fields) && fields.originalId !== undefined ? fields.originalId : segment.header.segId;
}

function summarizeSegment(segment: Segment): SegmentSummary {
  const { header } = segment;
  const original = wireId(segment);
  const id = typeof original === 'string' && /^H[IKN][A-Z]{3}S?$/.test(original) ? original : '?';
  const ref = boundedInteger(header.refSegNr, 1, 999);
  const codes = feedbackAnswers(segment).answers.flatMap((answer) => boundedInteger(answer.code, 0, 9999) ?? []);
  return Object.freeze({
    id,
    nr: boundedInteger(header.segNr, 1, 999) ?? null,
    ...(ref === undefined ? {} : { ref }),
    ...(id === 'HIRMG' || id === 'HIRMS' ? { codes: Object.freeze(codes) } : {}),
  });
}

function encryptionEnvelope(wire: string): { index: number; wrappers: Segment[] } | undefined {
  let segments: Segment[];
  try {
    segments = Message.decode(wire, 'HNVSD').segments;
  } catch {
    return undefined;
  }
  const index = segments.findIndex((segment) => segment.header.segId === 'HNVSK');
  const data = segments.findIndex((segment) => wireId(segment) === 'HNVSD');
  return index !== -1 && data === index + 1 ? { index, wrappers: segments.slice(index, data + 1) } : undefined;
}

export function summarizeMessage(message: Message, wire?: string): readonly SegmentSummary[] {
  const segments = [...message.segments];
  const envelope = wire === undefined ? undefined : encryptionEnvelope(wire);
  if (envelope) segments.splice(envelope.index, 0, ...envelope.wrappers);
  return Object.freeze(segments.map(summarizeSegment));
}

const unmatchedReference: ReferenceSummary = Object.freeze({ messageNumber: false, dialog: false });

type SentHeader = { readonly msgNr: number; readonly dialogId: string; readonly initializes: boolean };

function referencesDialog(reference: unknown, sent: SentHeader, received: unknown): boolean {
  return reference === sent.dialogId || (sent.initializes && sent.dialogId === '0' && reference === received);
}

function summarizeReference(refMsg: unknown, sent: SentHeader, dialogId: unknown): ReferenceSummary {
  if (!isRecord(refMsg)) return unmatchedReference;
  return Object.freeze({
    messageNumber: refMsg.msgNr === sent.msgNr,
    dialog: referencesDialog(refMsg.dialogId, sent, dialogId),
  });
}

function summarizeHeader(reply: Message | undefined, sent: SentHeader): HeaderSummary {
  const first = reply?.segments[0];
  const header: unknown = first?.header.segId === 'HNHBK' ? first : undefined;
  if (!isRecord(header)) return Object.freeze({ messageNumber: false, dialog: false, reference: unmatchedReference });
  const { msgNr, dialogId, refMsg } = header;
  return Object.freeze({
    messageNumber: msgNr === sent.msgNr,
    dialog: sent.dialogId === '0' || dialogId === sent.dialogId,
    reference: refMsg === undefined ? 'absent' : summarizeReference(refMsg, sent, dialogId),
  });
}

function exchangeEvent(
  index: number,
  sent: SentHeader & { message: Message; wire: string },
  reply?: { message: Message; wire: string },
  transport?: 'unreadable' | 'failed',
): DiagnosticEvent {
  return Object.freeze({
    kind: 'exchange',
    index,
    sent: summarizeMessage(sent.message, sent.wire),
    reply: reply ? summarizeMessage(reply.message, reply.wire) : Object.freeze([]),
    header: summarizeHeader(reply?.message, sent),
    ...(transport === undefined ? {} : { transport }),
  });
}

function report(diagnostics: Diagnostics | undefined, event: () => DiagnosticEvent) {
  if (!diagnostics) return;
  try {
    diagnostics(event());
  } catch {}
}

function checkSdkSuccess(value: unknown, reason: FailureReason): asserts value is Record<string, unknown> {
  requireValid(isRecord(value), reason);
  requireValid(value.requiresTan !== true, 'approvalRequired');
  requireValid(value.success === true && value.requiresTan === false, reason);
}

export function createIngReader(
  inputProfile: IngProfile,
  exchange: FinTSTransport,
  clock: () => Date = () => new Date(),
  diagnostics?: Diagnostics,
): ReadAccount {
  let profile: IngProfile;
  try {
    const { accountKey, iban, productId, userId, pin } = inputProfile;
    profile = { accountKey, iban, productId, userId, pin };
  } catch {
    return async () => ({ kind: 'failed', authRejected: false, reason: 'invalidProfile' });
  }
  return async (inputWindow, previousSession) => {
    let phase: 'setup' | 'statement' | 'balance' = 'setup';
    let setupPhase: 'synchronization' | 'discovery' = 'synchronization';
    let libraryThrow: { readonly value: unknown } | undefined;
    const sdk: SdkCall = (call) => {
      try {
        return call();
      } catch (error) {
        libraryThrow = { value: error };
        throw error;
      }
    };
    const viaLibrary = async <T>(call: () => T | Promise<T>): Promise<T> => {
      try {
        return await call();
      } catch (error) {
        libraryThrow = { value: error };
        throw error;
      }
    };
    const thrownByLibrary = (error: unknown): boolean => libraryThrow !== undefined && Object.is(libraryThrow.value, error);
    let exchangeReason: FailureReason | undefined;
    let exchangeDetail: MismatchDetail | undefined;
    let exchangeOrigin: FailureOrigin = 'reader';
    try {
      validateProfile(profile);
      let window: ReadWindow;
      try {
        requireValid(isRecord(inputWindow), 'invalidWindow');
        const { accountKey, from, to } = inputWindow;
        window = { accountKey, from, to };
      } catch {
        throw new ValidationError('invalidWindow');
      }
      const { from, to } = window;
      const today = accountDay(clock());
      validateWindow(window, profile, today);
      const restored = savedSystemId(profile, previousSession);

      let account: SelectedAccount | undefined;
      let config: FinTSConfig | undefined;
      let statementOrder: StatementOrder | undefined;
      let balance: BookedBalance | undefined;
      let statementParts = 0;
      let exchanges = 0;
      let continuationMark: string | undefined;
      let statementFinished = false;
      const seenMarks = new Set<string>();
      const unverifiedDiscovery: Segment[] = [];

      const checkedExchange: FinTSTransport = async (url, wire) => {
        requireValid(url === ingFinTsUrl, 'transportFailed');
        requireValid(++exchanges <= maxExchanges, 'tooManyExchanges');
        const sent = checkedMessage(wire, 'unexpectedError', sdk);
        const request = sent.message;
        requireValid(
          request.segments.every((segment) => allowedSegments.has(segment.header.segId)),
          'unexpectedError',
        );
        requireValid(
          sdk(() => request.findAllSegments('HNSHK')).length === 1 && sdk(() => request.findAllSegments('HNSHA')).length === 1,
          'unexpectedError',
        );
        const orders = request.segments.filter((segment) => readOrderIds.includes(segment.header.segId));
        requireValid(orders.length <= 1, 'unexpectedError');
        const order = orders[0];
        const initializes = !!sdk(() => request.findSegment('HKIDN'));
        const outgoing = { ...sent, wire, initializes };
        const ends = !!sdk(() => request.findSegment('HKEND'));
        requireValid([initializes, ends, !!order].filter(Boolean).length === 1, 'unexpectedError');
        const orderId = order?.header.segId;
        const statement = orderId === 'HKCAZ' || orderId === 'HKKAZ';
        const requestsBalance = orderId === 'HKSAL';
        if (statement || requestsBalance) {
          const selected = account;
          const parameters = config;
          requireValid(selected && parameters, 'unexpectedError');
          const fields = segmentFields(order, 'unexpectedError');
          requireValid(matchesIdentity(fields.account, selected) && fields.allAccounts === false, 'unexpectedError');
          const current = parameters.bankingInformation.upd?.bankAccounts.filter((candidate) => matchesNational(candidate, selected));
          requireValid(current?.length === 1, 'accountNotFound');
          report(diagnostics, () => summarizeAccount(current[0], selected, parameters, sdk));
          requireValid(matchesSupportedAccount(current[0], selected, parameters, sdk), 'accountNotSupported');
          if (statement) {
            const canReadPage = phase === 'statement' && orderId === statementOrder && !statementFinished;
            requireValid(canReadPage && (fields.continuationMark || undefined) === continuationMark, 'unexpectedError');
            requireValid(dateDay(fields.from) === from && dateDay(fields.to) === to, 'unexpectedError');
          } else {
            requireValid(phase === 'balance' && !balance && !fields.continuationMark, 'unexpectedError');
          }
        }
        if (orderId === 'HKSPA') {
          const discovery = config && bankPermission(config, 'HKSPA', sdk);
          requireValid(discovery, 'unexpectedError');
          requireValid(!discovery.tanRequired, 'approvalRequired');
        }

        let reply: string;
        try {
          reply = await exchange(ingFinTsUrl, wire);
        } catch (error) {
          const unreadable = isUnreadableIngBody(error);
          report(diagnostics, () => exchangeEvent(exchanges, outgoing, undefined, unreadable ? 'unreadable' : 'failed'));
          throw new ValidationError(initializes && unreadable ? 'loginReplyUnreadable' : 'transportFailed');
        }
        const replyReason = initializes ? 'loginReplyUnreadable' : 'replyMalformed';
        let decoded: ReturnType<typeof decodedMessage>;
        try {
          decoded = decodedMessage(reply, replyReason, sdk);
        } catch (error) {
          report(diagnostics, () => exchangeEvent(exchanges, outgoing));
          throw error;
        }
        report(diagnostics, () => exchangeEvent(exchanges, outgoing, { message: decoded.message, wire: reply }));
        const received = checkedEnvelope(decoded, replyReason, sdk);
        const response = received.message;
        requireValid(received.msgNr === sent.msgNr, 'replyUncorrelated', 'messageNumber');
        requireValid(sent.dialogId === '0' || received.dialogId === sent.dialogId, 'replyUncorrelated', 'dialogId');
        const reference = received.refMsg;
        requireValid(
          !reference || (reference.msgNr === sent.msgNr && referencesDialog(reference.dialogId, outgoing, received.dialogId)),
          'replyUncorrelated',
          'messageReference',
        );
        const general = sdk(() => response.findAllSegments('HIRMG'));
        const segmentFeedback = sdk(() => response.findAllSegments('HIRMS'));
        const challenges = sdk(() => response.findAllSegments('HITAN'));
        const refersToRequest = (segment: Segment) => request.segments.some((sent) => sent.header.segNr === segment.header.refSegNr);
        const feedback = [...general, ...segmentFeedback].map((segment) => ({
          segment,
          correlated: segment.header.refSegNr === undefined ? segment.header.segId === 'HIRMG' : refersToRequest(segment),
          ...feedbackAnswers(segment),
        }));
        const answers = feedback.flatMap((group) => (group.correlated ? group.answers : []));
        requireValid(!answers.some((answer) => isAuthCode(answer.code)), 'loginRejected');
        requireValid(!initializes || !answers.some((answer) => answer.code >= 9000 && answer.code < 10000), 'initializationRefused');
        requireValid(
          feedback.every((group) => group.correlated),
          'replyUncorrelated',
          'feedbackReference',
        );
        requireValid(general.length <= 1 && challenges.length <= 1 && feedback.every((group) => !group.malformed), 'replyMalformed');
        requireValid(
          challenges.every((challenge) => challenge.header.refSegNr === undefined || refersToRequest(challenge)),
          'replyUncorrelated',
          'challengeReference',
        );
        const synchronizations = sdk(() => response.findAllSegments('HISYN'));
        const synchronizationRequest = sdk(() => request.findSegment('HKSYN'));
        const synchronization = synchronizations[0];
        if (synchronization) {
          requireValid(synchronizations.length === 1, 'replyMalformed');
          requireValid(initializes && synchronizationRequest, 'replyUncorrelated', 'synchronizationUnrequested');
          const ref = synchronization.header.refSegNr;
          requireValid(ref === undefined || ref === synchronizationRequest.header.segNr, 'replyUncorrelated', 'synchronizationReference');
          requireValid(validSystemId(segmentFields(synchronization, 'replyMalformed').systemId), 'invalidSession');
        }
        verifyDiscovery(response, order, config, account, unverifiedDiscovery, sdk);
        requireValid(!answers.some((answer) => isChallengeCode(answer.code)) && challenges.length === 0, 'approvalRequired');
        requireValid(received.dialogId !== '0', 'replyUncorrelated', 'dialogNotOpened');
        requireValid(!synchronizationRequest || synchronization, 'invalidSession');
        const orderFeedback = order
          ? feedback
              .filter(({ segment }) => segment.header.segId === 'HIRMS' && segment.header.refSegNr === order.header.segNr)
              .flatMap((group) => group.answers)
          : [];
        const marks = orderFeedback.filter((answer) => answer.code === 3040);
        const acceptedAnswers =
          answers.length > 0 && answers.every((answer) => infoCodes.has(answer.code) || (statement && answer.code === 3040));
        requireValid(acceptedAnswers, 'unexpectedBankAnswer');
        requireValid(answers.filter((answer) => answer.code === 3040).length === marks.length, 'replyUncorrelated', 'continuationCount');
        const messageSuccess = feedback.some(
          ({ segment, answers }) => segment.header.segId === 'HIRMG' && answers.some((answer) => answer.code === 20),
        );
        const orderSuccess = orderFeedback.some((answer) => answer.code === 20) || (segmentFeedback.length === 0 && messageSuccess);
        if (statement) {
          requireValid(order && account, 'unexpectedError');
          requireValid(marks.length === 1 || (marks.length === 0 && orderSuccess), 'unexpectedBankAnswer');
          const responseId = statementOrder === 'HKCAZ' ? 'HICAZ' : 'HIKAZ';
          const portions = sdk(() => response.findAllSegments(responseId));
          requireValid(portions.length > 0, 'statementSequenceBroken');
          for (const portion of portions) {
            checkOrderReply(portion, order, orderId);
            const fields = segmentFields(portion, 'replyMalformed');
            const payload = fields.bookedTransactions;
            if (statementOrder === 'HKCAZ') {
              requireValid(matchesIdentity(fields.account, account), 'statementAccountMismatch');
              requireValid(fields.camtDescriptor === ingCamtFormat, 'replyMalformed');
              const validPayload =
                isUnknownArray(payload) && payload.length > 0 && payload.every((part) => typeof part === 'string' && part.length > 0);
              requireValid(validPayload, 'replyMalformed');
              statementParts += payload.length;
            } else {
              requireValid(typeof payload === 'string' && payload.length > 0, 'replyMalformed');
              statementParts++;
            }
            requireValid(statementParts <= maxPages, 'statementSequenceBroken');
          }
          if (marks.length === 1) {
            const params = marks[0]?.params;
            requireValid(isUnknownArray(params) && params.length === 1, 'statementSequenceBroken');
            const mark = params[0];
            requireValid(typeof mark === 'string' && /^[\x20-\x7e\xa0-\xff]{1,35}$/.test(mark), 'statementSequenceBroken');
            requireValid(seenMarks.size < maxPages - 1 && !seenMarks.has(mark), 'statementSequenceBroken');
            seenMarks.add(mark);
            continuationMark = mark;
          } else {
            continuationMark = undefined;
            statementFinished = true;
          }
        } else if (requestsBalance) {
          requireValid(account && orderSuccess, 'unexpectedBankAnswer');
          const replies = sdk(() => response.findAllSegments('HISAL'));
          const selected = replies[0];
          requireValid(replies.length === 1 && selected, 'balanceInvalid');
          checkOrderReply(selected, order, 'HKSAL');
          balance = bookedBalance(selected, account, to, clock());
        } else if (ends) {
          requireValid(
            answers.some((answer) => answer.code === 100),
            'unexpectedBankAnswer',
          );
        } else {
          requireValid(
            answers.some((answer) => answer.code === 20),
            'unexpectedBankAnswer',
          );
        }
        return reply;
      };

      const transport: FinTSTransport = async (url, wire) => {
        try {
          return await checkedExchange(url, wire);
        } catch (error) {
          exchangeReason = failureReason(error);
          exchangeDetail = failureDetail(error);
          exchangeOrigin = thrownByLibrary(error) ? 'library' : 'reader';
          throw new ValidationError(exchangeReason, exchangeDetail);
        }
      };

      const created = await viaLibrary(() =>
        FinTSConfig.forFirstTimeUse(profile.productId, '1', ingFinTsUrl, ingBankCode, profile.userId, profile.pin),
      );
      config = created;
      created.bankingInformation.systemId = restored;
      const client = await viaLibrary(() => new FinTSClient(created, transport));
      const sync: unknown = await viaLibrary(() => client.synchronize());
      checkSdkSuccess(sync, 'unexpectedBankAnswer');
      let bpd = checkedBankParameters(config);
      const { systemId } = config.bankingInformation;
      requireValid(validSystemId(systemId) && (restored === '0' || restored === systemId), 'invalidSession');
      bpd.url = ingFinTsUrl;
      if (awaitsSepaDiscovery(config, profile.iban, sdk)) {
        const permission = bankPermission(config, 'HKSPA', sdk);
        requireValid(permission, 'accountNotFound');
        requireValid(!permission.tanRequired, 'approvalRequired');
        setupPhase = 'discovery';
        const discovery = await viaLibrary(() => new Dialog(created, false, transport).start());
        requireValid(discovery.has('HKSPA'), 'accountNotFound');
        checkSdkSuccess(discovery.get('HKSPA'), 'unexpectedBankAnswer');
        checkSdkSuccess(discovery.get('HKEND'), 'unexpectedBankAnswer');
        bpd = checkedBankParameters(config);
        bpd.url = ingFinTsUrl;
        requireValid(config.bankingInformation.systemId === systemId, 'invalidSession');
      }
      const accounts = config.bankingInformation.upd?.bankAccounts;
      requireValid(isUnknownArray(accounts), 'accountNotFound');
      const matches = accounts.filter((candidate) => isRecord(candidate) && candidate.iban === profile.iban);
      const sdkAccount = matches[0];
      requireValid(
        matches.length === 1 && sdkAccount && sameAccountNumber(sdkAccount.accountNumber, profile.iban.slice(-10)),
        'accountNotFound',
      );
      const subAccountId: unknown = sdkAccount.subAccountId;
      requireValid(subAccountId === undefined || typeof subAccountId === 'string', 'replyMalformed');
      const selected: SelectedAccount = { iban: profile.iban, accountNumber: sdkAccount.accountNumber, subAccountId };
      requireValid(accounts.filter((candidate) => matchesNational(candidate, selected)).length === 1, 'accountNotFound');
      report(diagnostics, () => summarizeAccount(sdkAccount, selected, config, sdk));
      requireValid(matchesSupportedAccount(sdkAccount, selected, config, sdk), 'accountNotSupported');
      account = selected;
      for (const reply of unverifiedDiscovery) verifySepaRows(reply, config, selected, sdk);
      const orders = getReadOrders(config, sdkAccount, today, from, sdk);
      requireValid(!orders.tanRequired, 'approvalRequired');
      if (orders.statementOrder === 'HKCAZ') {
        const capabilities = bpd.allowedTransactions.find((transaction) => transaction.transId === 'HKCAZ');
        requireValid(capabilities && isRecord(capabilities.params), 'ordersUnavailable');
        capabilities.params = { ...capabilities.params, supportedCamtFormats: [ingCamtFormat] };
      }
      phase = 'statement';
      const format = orders.statementOrder;
      statementOrder = format;
      const statement: unknown = await viaLibrary(() =>
        client.getAccountStatements(sdkAccount, new Date(from), new Date(to), format === 'HKCAZ'),
      );
      checkSdkSuccess(statement, 'unexpectedBankAnswer');
      requireValid(statementFinished && !continuationMark && statementParts > 0, 'statementSequenceBroken');
      requireValid(isUnknownArray(statement.statements) && statement.statements.length >= statementParts, 'statementSequenceBroken');
      const bookings = reconcileIngStatements(statement.statements, format, window, (identity) =>
        matchesStatementIdentity(identity, selected, format),
      );
      phase = 'balance';
      const result: unknown = await viaLibrary(() => client.getAccountBalance(sdkAccount));
      checkSdkSuccess(result, 'unexpectedBankAnswer');
      requireValid(isRecord(result.balance) && balance, 'balanceInvalid');
      requireValid(config.bankingInformation.systemId === systemId, 'invalidSession');
      return { kind: 'complete', bookings, balance, session: JSON.stringify([1, systemId, sessionBinding(profile, systemId)]) };
    } catch (error) {
      const reason = exchangeReason ?? failureReason(error);
      const detail = exchangeReason ? exchangeDetail : failureDetail(error);
      if (detail) report(diagnostics, () => Object.freeze({ kind: 'failure', reason, detail }));
      if (reason === 'unexpectedError') {
        const stage = phase === 'setup' ? setupPhase : phase;
        const traced: { source?: StageSource } = {};
        report(diagnostics, () => {
          const source = exchangeReason ? exchangeOrigin : failureSource(error, thrownByLibrary(error) ? 'library' : 'reader');
          traced.source = source;
          return Object.freeze({ kind: 'stage', phase: stage, source });
        });
        if (traced.source === 'mt940Frame') report(diagnostics, () => frameSummary(error));
      }
      if (reason === 'approvalRequired') return { kind: 'actionRequired', reason };
      if (reason === 'loginRejected' || reason === 'initializationRefused' || reason === 'loginReplyUnreadable') {
        return { kind: 'failed', authRejected: true, reason };
      }
      return phase === 'statement' ? { kind: 'incomplete', reason } : { kind: 'failed', authRejected: false, reason };
    }
  };
}
