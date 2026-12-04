import type { Message, Segment } from 'lib-fints';
import { requireValid } from './checks';
import type { SelectedDepot } from './ing-depot-match';
import { checkOrderReply, segmentFields } from './ing-message-envelope';
import type { PageProgress } from './ing-statement-pages';
import type { SdkCall } from './library-calls';

const maxPortions = 16;

export type DepotPhase = 'setup' | 'depot';

export interface DepotRead extends PageProgress {
  readonly depot: SelectedDepot;
  phase: DepotPhase;
  readonly parts: string[];
}

export function startDepotRead(depot: SelectedDepot): DepotRead {
  return {
    depot,
    phase: 'setup',
    parts: [],
    continuationMark: undefined,
    statementFinished: false,
    seenMarks: new Set<string>(),
  };
}

export function readDepotPortions(response: Message, order: Segment, read: DepotRead, sdk: SdkCall) {
  const portions = sdk(() => response.findAllSegments('HIWPD'));
  requireValid(portions.length > 0, 'statementSequenceBroken');
  for (const portion of portions) {
    checkOrderReply(portion, order, 'HKWPD');
    const payload = segmentFields(portion, 'replyMalformed').portfolioStatement;
    requireValid(typeof payload === 'string' && payload.length > 0, 'replyMalformed');
    read.parts.push(payload);
    requireValid(read.parts.length <= maxPortions, 'statementSequenceBroken');
  }
}
