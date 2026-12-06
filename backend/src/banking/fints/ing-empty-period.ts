import type { Message, Segment } from 'lib-fints';
import { isRecord, isUnknownArray, requireValid } from './checks';
import type { SdkCall } from './library-calls';

const emptyPeriodCode = 3010;

interface Answer {
  readonly code: number;
}

export function isEmptyPeriodAnswer(answer: Answer, statement: boolean): boolean {
  return statement && answer.code === emptyPeriodCode;
}

export function confirmsEmptyPeriod(answers: readonly Answer[], orderFeedback: readonly Answer[], marks: readonly Answer[]): boolean {
  const confirmations = orderFeedback.filter((answer) => answer.code === emptyPeriodCode).length;
  requireValid(answers.filter((answer) => answer.code === emptyPeriodCode).length === confirmations, 'unexpectedBankAnswer');
  requireValid(confirmations === 0 || marks.length === 0, 'unexpectedBankAnswer');
  return confirmations > 0;
}

export function checkEmptyPeriodReply(response: Message, order: Segment, sdk: SdkCall) {
  const responseId = order.header.segId === 'HKCAZ' ? 'HICAZ' : 'HIKAZ';
  const statements = sdk(() => response.findAllSegments(responseId));
  requireValid(
    statements.some((statement) => statement.header.refSegNr === order.header.segNr),
    'unexpectedBankAnswer',
  );
}

export function checkEmptyPeriodStatements(confirmed: boolean, statements: unknown) {
  if (!confirmed || !isUnknownArray(statements)) return;
  const holdsBooking = (statement: unknown) =>
    isRecord(statement) && isUnknownArray(statement.transactions) && statement.transactions.length > 0;
  requireValid(!statements.some(holdsBooking), 'unexpectedBankAnswer');
}
