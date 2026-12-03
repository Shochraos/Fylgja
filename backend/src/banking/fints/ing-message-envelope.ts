import type { Segment } from 'lib-fints';
import { Message } from 'lib-fints';
import { isRecord, requireValid, ValidationError } from './checks';
import type { SdkCall } from './library-calls';
import type { FailureReason } from './types';

const maxWireSize = 4 * 1024 * 1024;

export interface DecodedMessage {
  readonly message: Message;
  readonly length: number;
}

export function decodedMessage(wire: unknown, reason: FailureReason, sdk: SdkCall): DecodedMessage {
  requireValid(typeof wire === 'string' && wire.length > 0 && wire.length <= maxWireSize && wire.endsWith("'"), reason);
  try {
    return { message: sdk(() => Message.decode(wire)), length: wire.length };
  } catch {
    throw new ValidationError(reason);
  }
}

export function checkedEnvelope({ message, length }: DecodedMessage, reason: FailureReason, sdk: SdkCall) {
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

export function checkedMessage(wire: unknown, reason: FailureReason, sdk: SdkCall) {
  return checkedEnvelope(decodedMessage(wire, reason, sdk), reason, sdk);
}

export function segmentFields(segment: unknown, reason: FailureReason): Record<string, unknown> {
  requireValid(isRecord(segment), reason);
  return segment;
}

export function checkOrderReply(reply: Segment, order: Segment | undefined, expectedOrder: string) {
  requireValid(order?.header.segId === expectedOrder, 'replyUncorrelated', 'orderReplyMissing');
  requireValid(
    reply.header.refSegNr === order.header.segNr && reply.header.version === order.header.version,
    'replyUncorrelated',
    'orderReplyReference',
  );
}
