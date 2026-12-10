import type { Message } from 'lib-fints';
import { requireValid } from './checks';
import type { FailureReason } from './types';

const maxSegments = 1000;
const maxSegmentsOfKind: Readonly<Record<string, number>> = { HIUPD: 200, HITANS: 16 };

export function checkReplyBounds(message: Message, reason: FailureReason): void {
  requireValid(message.segments.length <= maxSegments, reason);
  const counts = new Map<string, number>();
  for (const { header } of message.segments) counts.set(header.segId, (counts.get(header.segId) ?? 0) + 1);
  for (const [segmentId, limit] of Object.entries(maxSegmentsOfKind)) requireValid((counts.get(segmentId) ?? 0) <= limit, reason);
}
