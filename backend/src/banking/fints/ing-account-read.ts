import type { BankAccount, FinTSClient, FinTSConfig } from 'lib-fints';
import { isRecord, isUnknownArray, requireValid } from './checks';
import { checkReadableEntry, matchesStatementIdentity, type SelectedAccount, summarizeAccount } from './ing-account-match';
import { checkedBankParameters, getReadOrders } from './ing-bank-parameters';
import type { ExchangeContext } from './ing-checked-exchange';
import { type Diagnostics, report } from './ing-diagnostic-events';
import { checkEmptyPeriodStatements } from './ing-empty-period';
import { readPendingEntries } from './ing-pending';
import { startAccountRead } from './ing-statement-pages';
import { ingCamtFormat, reconcileIngStatements } from './ing-statements';
import type { FailureReason, ReadResult, ReadWindow } from './types';

export interface LoggedInBank {
  readonly config: FinTSConfig;
  readonly client: FinTSClient;
  readonly systemId: string;
}

export interface AccountReadRequest {
  readonly window: ReadWindow;
  readonly iban: string;
  readonly today: string;
  readonly session: string;
}

export function checkSdkSuccess(value: unknown, reason: FailureReason): asserts value is Record<string, unknown> {
  requireValid(isRecord(value), reason);
  requireValid(value.requiresTan !== true, 'approvalRequired');
  requireValid(value.success === true && value.requiresTan === false, reason);
}

function selectAccount(
  config: FinTSConfig,
  iban: string,
  context: ExchangeContext,
  diagnostics: Diagnostics | undefined,
): { sdkAccount: BankAccount; selected: SelectedAccount } {
  const { sdk } = context.calls;
  const check = checkReadableEntry(config.bankingInformation.upd?.bankAccounts, iban, config, context.discoveries, sdk);
  const { entry, account } = check;
  if (entry && account) report(diagnostics, () => summarizeAccount(entry, account, config, sdk));
  requireValid(check.kind === 'selected', check.kind === 'refused' ? check.reason : 'accountNotFound');
  return { sdkAccount: check.entry, selected: check.account };
}

function offerCamtFormat(config: FinTSConfig) {
  const capabilities = checkedBankParameters(config).allowedTransactions.find((transaction) => transaction.transId === 'HKCAZ');
  requireValid(capabilities && isRecord(capabilities.params), 'ordersUnavailable');
  capabilities.params = { ...capabilities.params, supportedCamtFormats: [ingCamtFormat] };
}

export async function readAccountOver(
  login: LoggedInBank,
  context: ExchangeContext,
  request: AccountReadRequest,
  diagnostics?: Diagnostics,
): Promise<ReadResult> {
  const { config, client, systemId } = login;
  const { sdk, viaLibrary } = context.calls;
  const { window, iban, today } = request;
  const { from, to } = window;
  const { sdkAccount, selected } = selectAccount(config, iban, context, diagnostics);
  const read = startAccountRead(selected, from, to);
  context.read = read;
  const orders = getReadOrders(config, sdkAccount, today, from, sdk);
  requireValid(!orders.tanRequired, 'approvalRequired');
  if (orders.statementOrder === 'HKCAZ') offerCamtFormat(config);
  read.phase = 'statement';
  const format = orders.statementOrder;
  read.statementOrder = format;
  const statement: unknown = await viaLibrary(() =>
    client.getAccountStatements(sdkAccount, new Date(from), new Date(to), format === 'HKCAZ'),
  );
  checkSdkSuccess(statement, 'unexpectedBankAnswer');
  checkEmptyPeriodStatements(read.emptyPeriod, statement.statements);
  requireValid(read.statementFinished && !read.continuationMark && read.statementParts > 0, 'statementSequenceBroken');
  requireValid(isUnknownArray(statement.statements) && statement.statements.length >= read.statementParts, 'statementSequenceBroken');
  const matchesAccount = (identity: string) => matchesStatementIdentity(identity, selected, format);
  const { bookings, closing } = reconcileIngStatements(statement.statements, format, window, matchesAccount);
  const pending = readPendingEntries(statement.notedStatements, format, read.notedParts, matchesAccount);
  read.phase = 'balance';
  const result: unknown = await viaLibrary(() => client.getAccountBalance(sdkAccount));
  checkSdkSuccess(result, 'unexpectedBankAnswer');
  requireValid(isRecord(result.balance) && read.balance, 'balanceInvalid');
  requireValid(config.bankingInformation.systemId === systemId, 'invalidSession');
  return { kind: 'complete', bookings, pending, balance: read.balance, closingBalance: closing, session: request.session };
}
