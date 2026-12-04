import type { FinTSConfig } from 'lib-fints';
import { requireValid, ValidationError } from './checks';
import { checkedDepotStatement } from './depot-statement';
import { mt535FrameSummary } from './failure-stage';
import { ingBankCode, ingCurrency, sameAccountNumber } from './ing-account-match';
import { checkSdkSuccess, type LoggedInBank } from './ing-account-read';
import { bankPermission } from './ing-bank-parameters';
import type { ExchangeContext } from './ing-checked-exchange';
import { type DepotSelection, selectDepot } from './ing-depot-match';
import { startDepotRead } from './ing-depot-pages';
import { type Diagnostics, report } from './ing-diagnostic-events';
import type { SdkCall } from './library-calls';
import { parseMt535 } from './mt535-statement';
import type { DepotReadResult } from './types';

export type SendableDepot = Extract<DepotSelection, { kind: 'selected' }>;

export interface DepotReadRequest {
  readonly depotNumber: string;
  readonly today: string;
  readonly session: string;
}

export function sendableDepot(config: FinTSConfig, depotNumber: string, sdk: SdkCall): SendableDepot {
  const selection = selectDepot(config.bankingInformation.upd?.bankAccounts, depotNumber, config, sdk);
  requireValid(selection.kind === 'selected', selection.kind === 'refused' ? selection.reason : 'accountNotFound');
  const permission = bankPermission(config, 'HKWPD', sdk, selection.entry);
  requireValid(permission, 'ordersUnavailable');
  requireValid(!permission.tanRequired, 'approvalRequired');
  return selection;
}

export async function readDepotOver(
  login: LoggedInBank,
  context: ExchangeContext,
  request: DepotReadRequest,
  diagnostics?: Diagnostics,
): Promise<DepotReadResult> {
  const { config, client, systemId } = login;
  const { sdk, viaLibrary } = context.calls;
  const { depotNumber, today } = request;
  const { entry, depot } = sendableDepot(config, depotNumber, sdk);
  const read = startDepotRead(depot);
  context.depot = read;
  read.phase = 'depot';
  const answer: unknown = await viaLibrary(() => client.getPortfolio(entry));
  checkSdkSuccess(answer, 'unexpectedBankAnswer');
  requireValid(read.statementFinished && !read.continuationMark && read.parts.length > 0, 'statementSequenceBroken');
  const parsed = parseMt535(read.parts.join(''));
  if (parsed.kind === 'rejected') {
    report(diagnostics, () => mt535FrameSummary(parsed.position));
    throw new ValidationError(parsed.reason);
  }
  const statement = checkedDepotStatement(parsed.statement, {
    matchesSafekeeping: (bankCode, account) => bankCode === ingBankCode && sameAccountNumber(account, depotNumber),
    currency: ingCurrency,
    today,
  });
  requireValid(config.bankingInformation.systemId === systemId, 'invalidSession');
  return { kind: 'complete', statement, session: request.session };
}
