import type { FinTSConfig, FinTSTransport, Segment } from 'lib-fints';
import { Message } from 'lib-fints';
import {
  accountDay,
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
import type { FailureOrigin } from './failure-stage';
import { matchesIdentity, matchesNational, matchesSupportedAccount, type SelectedAccount, summarizeAccount } from './ing-account-match';
import { bankPermission } from './ing-bank-parameters';
import { type Diagnostics, exchangeEvent, feedbackAnswers, referencesDialog, report } from './ing-diagnostic-events';
import { isValidSystemId } from './ing-session-token';
import type { StatementOrder } from './ing-statements';
import { ingCamtFormat } from './ing-statements';
import { ingFinTsUrl, isUnreadableIngBody } from './ing-transport';
import type { LibraryCalls, SdkCall } from './library-calls';
import type { BookedBalance, FailureReason } from './types';

const maxPages = 16;
const maxWireSize = 4 * 1024 * 1024;
const maxExchanges = 32;
const readOrderIds = ['HKKAZ', 'HKCAZ', 'HKSAL', 'HKSPA'];
const allowedSegments = new Set(['HNHBK', 'HNHBS', 'HNSHK', 'HNSHA', 'HKIDN', 'HKVVB', 'HKSYN', 'HKEND', ...readOrderIds]);
const infoCodes = new Set([10, 20, 100, 3050, 3060, 3920]);

export type ReadPhase = 'setup' | 'statement' | 'balance';

export interface AccountRead {
  readonly account: SelectedAccount;
  readonly from: string;
  readonly to: string;
  phase: ReadPhase;
  statementOrder: StatementOrder | undefined;
  balance: BookedBalance | undefined;
  statementParts: number;
  continuationMark: string | undefined;
  statementFinished: boolean;
  readonly seenMarks: Set<string>;
}

export interface ExchangeFailure {
  readonly reason: FailureReason;
  readonly detail: MismatchDetail | undefined;
  readonly origin: FailureOrigin;
}

export interface ExchangeContext {
  config: FinTSConfig | undefined;
  read: AccountRead | undefined;
  calls: LibraryCalls;
  budget: number;
  index: number;
  failure: ExchangeFailure | undefined;
  readonly discoveries: Segment[];
}

export function startAccountRead(account: SelectedAccount, from: string, to: string): AccountRead {
  return {
    account,
    from,
    to,
    phase: 'setup',
    statementOrder: undefined,
    balance: undefined,
    statementParts: 0,
    continuationMark: undefined,
    statementFinished: false,
    seenMarks: new Set<string>(),
  };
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

export function verifySepaRows(reply: Segment, config: FinTSConfig, account: SelectedAccount, sdk: SdkCall) {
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

function verifyDiscovery(response: Message, order: Segment | undefined, context: ExchangeContext, sdk: SdkCall) {
  const { config, read } = context;
  for (const reply of sdk(() => response.findAllSegments('HISPA'))) {
    checkOrderReply(reply, order, 'HKSPA');
    if (read && config) verifySepaRows(reply, config, read.account, sdk);
    context.discoveries.push(reply);
  }
}

function checkAccountOrder(order: Segment, orderId: string, context: ExchangeContext, diagnostics: Diagnostics | undefined) {
  const { sdk } = context.calls;
  const { read, config } = context;
  requireValid(read && config, 'unexpectedError');
  const selected = read.account;
  const fields = segmentFields(order, 'unexpectedError');
  requireValid(matchesIdentity(fields.account, selected) && fields.allAccounts === false, 'unexpectedError');
  const current = config.bankingInformation.upd?.bankAccounts.filter((candidate) => matchesNational(candidate, selected));
  requireValid(current?.length === 1, 'accountNotFound');
  report(diagnostics, () => summarizeAccount(current[0], selected, config, sdk));
  requireValid(matchesSupportedAccount(current[0], selected, config, sdk), 'accountNotSupported');
  if (orderId === 'HKSAL') {
    requireValid(read.phase === 'balance' && !read.balance && !fields.continuationMark, 'unexpectedError');
    return;
  }
  const canReadPage = read.phase === 'statement' && orderId === read.statementOrder && !read.statementFinished;
  requireValid(canReadPage && (fields.continuationMark || undefined) === read.continuationMark, 'unexpectedError');
  requireValid(dateDay(fields.from) === read.from && dateDay(fields.to) === read.to, 'unexpectedError');
}

function readStatementPortions(response: Message, order: Segment, read: AccountRead, sdk: SdkCall) {
  const responseId = read.statementOrder === 'HKCAZ' ? 'HICAZ' : 'HIKAZ';
  const portions = sdk(() => response.findAllSegments(responseId));
  requireValid(portions.length > 0, 'statementSequenceBroken');
  for (const portion of portions) {
    checkOrderReply(portion, order, order.header.segId);
    const fields = segmentFields(portion, 'replyMalformed');
    const payload = fields.bookedTransactions;
    if (read.statementOrder === 'HKCAZ') {
      requireValid(matchesIdentity(fields.account, read.account), 'statementAccountMismatch');
      requireValid(fields.camtDescriptor === ingCamtFormat, 'replyMalformed');
      const validPayload =
        isUnknownArray(payload) && payload.length > 0 && payload.every((part) => typeof part === 'string' && part.length > 0);
      requireValid(validPayload, 'replyMalformed');
      read.statementParts += payload.length;
    } else {
      requireValid(typeof payload === 'string' && payload.length > 0, 'replyMalformed');
      read.statementParts++;
    }
    requireValid(read.statementParts <= maxPages, 'statementSequenceBroken');
  }
}

function followContinuation(read: AccountRead, marks: readonly { params?: unknown }[]) {
  if (marks.length !== 1) {
    read.continuationMark = undefined;
    read.statementFinished = true;
    return;
  }
  const params = marks[0]?.params;
  requireValid(isUnknownArray(params) && params.length === 1, 'statementSequenceBroken');
  const mark = params[0];
  requireValid(typeof mark === 'string' && /^[\x20-\x7e\xa0-\xff]{1,35}$/.test(mark), 'statementSequenceBroken');
  requireValid(read.seenMarks.size < maxPages - 1 && !read.seenMarks.has(mark), 'statementSequenceBroken');
  read.seenMarks.add(mark);
  read.continuationMark = mark;
}

export function createCheckedTransport(
  exchange: FinTSTransport,
  context: ExchangeContext,
  clock: () => Date,
  diagnostics?: Diagnostics,
): FinTSTransport {
  const checkedExchange: FinTSTransport = async (url, wire) => {
    const { sdk } = context.calls;
    requireValid(url === ingFinTsUrl, 'transportFailed');
    const index = ++context.index;
    requireValid(++context.budget <= maxExchanges, 'tooManyExchanges');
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
    if (order && orderId && (statement || requestsBalance)) checkAccountOrder(order, orderId, context, diagnostics);
    if (orderId === 'HKSPA') {
      const discovery = context.config && bankPermission(context.config, 'HKSPA', sdk);
      requireValid(discovery, 'unexpectedError');
      requireValid(!discovery.tanRequired, 'approvalRequired');
    }

    let reply: string;
    try {
      reply = await exchange(ingFinTsUrl, wire);
    } catch (error) {
      const unreadable = isUnreadableIngBody(error);
      report(diagnostics, () => exchangeEvent(index, outgoing, undefined, unreadable ? 'unreadable' : 'failed'));
      throw new ValidationError(initializes && unreadable ? 'loginReplyUnreadable' : 'transportFailed');
    }
    const replyReason = initializes ? 'loginReplyUnreadable' : 'replyMalformed';
    let decoded: ReturnType<typeof decodedMessage>;
    try {
      decoded = decodedMessage(reply, replyReason, sdk);
    } catch (error) {
      report(diagnostics, () => exchangeEvent(index, outgoing));
      throw error;
    }
    report(diagnostics, () => exchangeEvent(index, outgoing, { message: decoded.message, wire: reply }));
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
      requireValid(isValidSystemId(segmentFields(synchronization, 'replyMalformed').systemId), 'invalidSession');
    }
    verifyDiscovery(response, order, context, sdk);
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
    const { read } = context;
    if (statement) {
      requireValid(order && read, 'unexpectedError');
      requireValid(marks.length === 1 || (marks.length === 0 && orderSuccess), 'unexpectedBankAnswer');
      readStatementPortions(response, order, read, sdk);
      followContinuation(read, marks);
    } else if (requestsBalance) {
      requireValid(read && orderSuccess, 'unexpectedBankAnswer');
      const replies = sdk(() => response.findAllSegments('HISAL'));
      const selected = replies[0];
      requireValid(replies.length === 1 && selected, 'balanceInvalid');
      checkOrderReply(selected, order, 'HKSAL');
      read.balance = bookedBalance(selected, read.account, read.to, clock());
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

  return async (url, wire) => {
    try {
      return await checkedExchange(url, wire);
    } catch (error) {
      const reason = failureReason(error);
      const detail = failureDetail(error);
      context.failure = { reason, detail, origin: context.calls.thrownByLibrary(error) ? 'library' : 'reader' };
      throw new ValidationError(reason, detail);
    }
  };
}
