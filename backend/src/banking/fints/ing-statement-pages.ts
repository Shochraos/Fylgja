import type { Message, Segment } from 'lib-fints';
import { isUnknownArray, requireValid } from './checks';
import { matchesIdentity, type SelectedAccount } from './ing-account-match';
import { checkOrderReply, segmentFields } from './ing-message-envelope';
import type { StatementOrder } from './ing-statements';
import { ingCamtFormat } from './ing-statements';
import type { SdkCall } from './library-calls';
import type { BookedBalance } from './types';

const maxPages = 16;

export type ReadPhase = 'setup' | 'statement' | 'balance';

export interface PageProgress {
  continuationMark: string | undefined;
  statementFinished: boolean;
  readonly seenMarks: Set<string>;
}

export interface AccountRead extends PageProgress {
  readonly account: SelectedAccount;
  readonly from: string;
  readonly to: string;
  phase: ReadPhase;
  statementOrder: StatementOrder | undefined;
  balance: BookedBalance | undefined;
  statementParts: number;
  notedParts: number;
  emptyPeriod: boolean;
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
    notedParts: 0,
    emptyPeriod: false,
    continuationMark: undefined,
    statementFinished: false,
    seenMarks: new Set<string>(),
  };
}

function notedPartCount(noted: unknown, order: StatementOrder | undefined): number {
  if (noted === undefined) return 0;
  if (order === 'HKCAZ') {
    requireValid(isUnknownArray(noted) && noted.every((part) => typeof part === 'string'), 'replyMalformed');
    return noted.filter((part) => part !== '').length;
  }
  requireValid(typeof noted === 'string', 'replyMalformed');
  return noted === '' ? 0 : 1;
}

export function readStatementPortions(response: Message, order: Segment, read: AccountRead, sdk: SdkCall) {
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
    read.notedParts += notedPartCount(fields.notedTransactions, read.statementOrder);
    requireValid(read.statementParts <= maxPages, 'statementSequenceBroken');
  }
}

export function followContinuation(read: PageProgress, marks: readonly { params?: unknown }[]) {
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
