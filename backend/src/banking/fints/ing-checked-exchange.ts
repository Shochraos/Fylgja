import type { FinTSConfig, FinTSTransport, Message, Segment } from 'lib-fints';
import { failureDetail, failureReason, isAuthCode, isChallengeCode, type MismatchDetail, requireValid, ValidationError } from './checks';
import type { FailureOrigin } from './failure-stage';
import {
  matchesBank,
  matchesIdentity,
  matchesNational,
  matchesSupportedAccount,
  sameAccountNumber,
  summarizeAccount,
  verifySepaRows,
} from './ing-account-match';
import { bankPermission } from './ing-bank-parameters';
import { bookedBalance, dateDay } from './ing-booked-balance';
import { type DepotRead, readDepotPortions } from './ing-depot-pages';
import { type Diagnostics, exchangeEvent, feedbackAnswers, referencesDialog, report } from './ing-diagnostic-events';
import { checkEmptyPeriodReply, confirmsEmptyPeriod, isEmptyPeriodAnswer } from './ing-empty-period';
import { checkedEnvelope, checkedMessage, checkOrderReply, decodedMessage, segmentFields } from './ing-message-envelope';
import { checkReplyBounds } from './ing-reply-bounds';
import { isValidSystemId } from './ing-session-token';
import { type AccountRead, followContinuation, readStatementPortions } from './ing-statement-pages';
import { ingFinTsUrl, isUnreadableIngBody } from './ing-transport';
import type { LibraryCalls, SdkCall } from './library-calls';
import type { FailureReason } from './types';

const maxExchanges = 32;
const readOrderIds = ['HKKAZ', 'HKCAZ', 'HKSAL', 'HKSPA', 'HKWPD'];
const allowedSegments = new Set(['HNHBK', 'HNHBS', 'HNSHK', 'HNSHA', 'HKIDN', 'HKVVB', 'HKSYN', 'HKEND', ...readOrderIds]);
const infoCodes = new Set([10, 20, 100, 3050, 3060, 3920]);

export interface ExchangeFailure {
  readonly reason: FailureReason;
  readonly detail: MismatchDetail | undefined;
  readonly origin: FailureOrigin;
}

export interface ExchangeContext {
  config: FinTSConfig | undefined;
  read: AccountRead | undefined;
  depot: DepotRead | undefined;
  calls: LibraryCalls;
  budget: number;
  index: number;
  failure: ExchangeFailure | undefined;
  readonly discoveries: Segment[];
}

type CheckedRequest = ReturnType<typeof checkedRequest>;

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

function checkDepotOrder(order: Segment, context: ExchangeContext) {
  const { depot: read } = context;
  requireValid(read && read.phase === 'depot' && !read.statementFinished, 'unexpectedError');
  const { depot, currency, priceQuality, maxEntries, continuationMark } = segmentFields(order, 'unexpectedError');
  const named = segmentFields(depot, 'unexpectedError');
  const sameDepot = sameAccountNumber(named.accountNumber, read.depot.accountNumber) && named.subAccountId === undefined;
  requireValid(sameDepot && matchesBank(named.bank), 'unexpectedError');
  requireValid(currency === undefined && priceQuality === undefined && maxEntries === undefined, 'unexpectedError');
  requireValid((continuationMark || undefined) === read.continuationMark, 'unexpectedError');
}

function checkedRequest(wire: string, context: ExchangeContext, diagnostics: Diagnostics | undefined) {
  const { sdk } = context.calls;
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
  const depot = orderId === 'HKWPD';
  if (order && orderId && (statement || requestsBalance)) checkAccountOrder(order, orderId, context, diagnostics);
  if (order && depot) checkDepotOrder(order, context);
  if (orderId === 'HKSPA') {
    const discovery = context.config && bankPermission(context.config, 'HKSPA', sdk);
    requireValid(discovery, 'unexpectedError');
    requireValid(!discovery.tanRequired, 'approvalRequired');
  }
  return { sent, request, order, initializes, outgoing, ends, statement, requestsBalance, depot };
}

function checkSynchronization(response: Message, request: Message, initializes: boolean, sdk: SdkCall) {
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
  return { requested: !!synchronizationRequest, answered: !!synchronization };
}

function evaluatedFeedback(response: Message, checked: CheckedRequest, context: ExchangeContext, receivedDialogId: string) {
  const { sdk } = context.calls;
  const { request, order, initializes, statement, depot } = checked;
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
  const synchronization = checkSynchronization(response, request, initializes, sdk);
  verifyDiscovery(response, order, context, sdk);
  requireValid(!answers.some((answer) => isChallengeCode(answer.code)) && challenges.length === 0, 'approvalRequired');
  requireValid(receivedDialogId !== '0', 'replyUncorrelated', 'dialogNotOpened');
  requireValid(!synchronization.requested || synchronization.answered, 'invalidSession');
  const orderFeedback = order
    ? feedback
        .filter(({ segment }) => segment.header.segId === 'HIRMS' && segment.header.refSegNr === order.header.segNr)
        .flatMap((group) => group.answers)
    : [];
  const marks = orderFeedback.filter((answer) => answer.code === 3040);
  const acceptedAnswers =
    answers.length > 0 &&
    answers.every(
      (answer) => infoCodes.has(answer.code) || ((statement || depot) && answer.code === 3040) || isEmptyPeriodAnswer(answer, statement),
    );
  requireValid(acceptedAnswers, 'unexpectedBankAnswer');
  const emptyPeriod = statement && confirmsEmptyPeriod(answers, orderFeedback, marks);
  requireValid(answers.filter((answer) => answer.code === 3040).length === marks.length, 'replyUncorrelated', 'continuationCount');
  const messageSuccess = feedback.some(
    ({ segment, answers }) => segment.header.segId === 'HIRMG' && answers.some((answer) => answer.code === 20),
  );
  const orderSuccess =
    emptyPeriod || orderFeedback.some((answer) => answer.code === 20) || (segmentFeedback.length === 0 && messageSuccess);
  return { answers, marks, orderSuccess, emptyPeriod };
}

function applyReply(
  response: Message,
  checked: CheckedRequest,
  feedback: ReturnType<typeof evaluatedFeedback>,
  context: ExchangeContext,
  clock: () => Date,
) {
  const { sdk } = context.calls;
  const { order, statement, requestsBalance, ends, depot } = checked;
  const { answers, marks, orderSuccess, emptyPeriod } = feedback;
  const { read } = context;
  if (depot) {
    requireValid(order && context.depot, 'unexpectedError');
    requireValid(marks.length === 1 || (marks.length === 0 && orderSuccess), 'unexpectedBankAnswer');
    readDepotPortions(response, order, context.depot, sdk);
    followContinuation(context.depot, marks);
  } else if (statement) {
    requireValid(order && read, 'unexpectedError');
    requireValid(marks.length === 1 || (marks.length === 0 && orderSuccess), 'unexpectedBankAnswer');
    if (emptyPeriod) checkEmptyPeriodReply(response, order, sdk);
    read.emptyPeriod ||= emptyPeriod;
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
    const checked = checkedRequest(wire, context, diagnostics);
    const { sent, outgoing, initializes } = checked;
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
      checkReplyBounds(decoded.message, replyReason);
    } catch (error) {
      report(diagnostics, () => exchangeEvent(index, outgoing));
      throw error;
    }
    report(diagnostics, () => exchangeEvent(index, outgoing, { message: decoded.message, wire: reply }));
    const received = checkedEnvelope(decoded, replyReason, sdk);
    requireValid(received.msgNr === sent.msgNr, 'replyUncorrelated', 'messageNumber');
    requireValid(sent.dialogId === '0' || received.dialogId === sent.dialogId, 'replyUncorrelated', 'dialogId');
    const reference = received.refMsg;
    requireValid(
      !reference || (reference.msgNr === sent.msgNr && referencesDialog(reference.dialogId, outgoing, received.dialogId)),
      'replyUncorrelated',
      'messageReference',
    );
    const feedback = evaluatedFeedback(received.message, checked, context, received.dialogId);
    applyReply(received.message, checked, feedback, context, clock);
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
