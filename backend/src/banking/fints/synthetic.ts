import { Message } from 'lib-fints';
import type { FinTSTransport, Segment } from 'lib-fints';
import { camtFormat, createOfflineReader, offlineUrl } from './reader';
import type { SyntheticProfile } from './reader';
import type { ReadAccount } from './types';

type Scenario = 'initial' | 'repeat' | 'empty' | 'challenge' | 'interrupted' | 'parseError' | 'authRejected';
type Format = 'MT940' | 'CAMT';
type RequestHeader = Segment & { dialogId: string; msgNr: number };
type RequestOrder = Segment & { from: Date; to: Date; continuationMark?: string };
type Purchase = { booking: string; value: string; debit: boolean; amount: string; description: string };

export const fixtureCanary = 'SYNTHETIC_PRIVATE_CANARY';
export const syntheticProfile: SyntheticProfile = {
  accountKey: 'demo',
  accountNumber: '0000000042',
  subAccountId: '02',
  iban: 'DE00000000000000000042',
  bankId: '00000000',
  systemId: 'SYNTHETICSYS',
  userId: 'SyntheticCustomer',
  pin: fixtureCanary,
  productId: 'SYNTHETICPRODUCT',
  balanceTimeZone: 'UTC',
};

const bpdVersion = 7;
const updVersion = 11;
const twin: Purchase = { booking: '2026-01-06', value: '2026-01-07', debit: true, amount: '12.34', description: 'Demo shop' };
const newBooking: Purchase = { booking: '2026-01-29', value: '2026-01-30', debit: false, amount: '0.01', description: 'Demo refund' };
const escapeField = (value: string) => value.replace(/[?:+@']/g, '?$&');
const binary = (value: string) => `@${value.length}@${value}`;

function requireFixture(condition: unknown): asserts condition {
  if (!condition) {
    throw new Error('Unexpected offline FinTS dialogue');
  }
}

function reply(header: RequestHeader, segments: readonly string[]): string {
  const dialogId = header.dialogId === '0' ? 'SYNTHETICDIALOG' : header.dialogId;
  const body = `+300+${dialogId}+${header.msgNr}'${segments.join("'")}'HNHBS:${segments.length + 2}:1+${header.msgNr}'`;
  const prefix = 'HNHBK:1:3+';
  return `${prefix}${String(prefix.length + 12 + body.length).padStart(12, '0')}${body}`;
}

function mt940(purchases: readonly Purchase[], page: number, malformed: boolean): string {
  const { bankId, accountNumber } = syntheticProfile;
  const centDate = (value: string) => value.slice(2).replaceAll('-', '');
  const lines = [`:20:DEMO${page}`, `:25:${bankId}/${accountNumber}`, `:28C:${page}/1`, ':60F:C260101EUR100,00'];
  for (const entry of purchases) {
    lines.push(`:61:${centDate(entry.value)}${centDate(entry.booking).slice(2)}${entry.debit ? 'D' : 'C'}${entry.amount.replace('.', ',')}NMSCNONREF`,
      `:86:999?20${entry.description}`);
  }
  if (malformed) {
    lines.push(`:61:2601070106D${fixtureCanary}`);
  }
  lines.push(':62F:C260131EUR75,32', '-');
  return `${lines.join('\r\n')}\r\n`;
}

function camt(purchases: readonly Purchase[], page: number, malformed: boolean): string {
  const entries = purchases.map(entry => `<Ntry><Amt Ccy="EUR">${entry.amount}</Amt><CdtDbtInd>${entry.debit ? 'DBIT' : 'CRDT'}</CdtDbtInd>` +
    '<Sts><Cd>BOOK</Cd></Sts>' +
    `<BookgDt><Dt>${entry.booking}</Dt></BookgDt><ValDt><Dt>${entry.value}</Dt></ValDt>` +
    `<AddtlNtryInf>${entry.description}</AddtlNtryInf></Ntry>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="${camtFormat}"><BkToCstmrAcctRpt>` +
    `<GrpHdr><MsgId>DEMO${page}</MsgId><CreDtTm>2026-01-31T13:45:59Z</CreDtTm></GrpHdr><Rpt><Id>DEMO${page}</Id>` +
    `<Acct><Id><IBAN>${syntheticProfile.iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
    '<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">75.32</Amt><CdtDbtInd>CRDT</CdtDbtInd>' +
    `<Dt><Dt>2026-01-31</Dt></Dt></Bal>${entries}${malformed ? `<${fixtureCanary}>` : ''}</Rpt></BkToCstmrAcctRpt></Document>`;
}

export function syntheticBank(scenario: Scenario, format: Format = 'MT940'): FinTSTransport {
  return async (url, wire) => {
    requireFixture(url === offlineUrl);
    const request = Message.decode(wire);
    const header = request.findSegment<RequestHeader>('HNHBK');
    const trailer = request.findSegment<RequestHeader>('HNHBS');
    const signature = request.findSegment<Segment & { customSignature?: { pin: string; tan?: string } }>('HNSHA');
    requireFixture(header && trailer?.msgNr === header.msgNr && wire.includes(fixtureCanary) && !signature?.customSignature?.tan);
    const { bankId, accountNumber, subAccountId, iban, userId, systemId } = syntheticProfile;
    const national = `${accountNumber}:${subAccountId}:280:${bankId}`;
    const orderId = format === 'MT940' ? 'HKKAZ' : 'HKCAZ';
    const handled = 'HIRMG:2:2+0010::Received';
    const accepted = 'HIRMG:2:2+0020::Order executed';
    if (scenario === 'authRejected') {
      return reply(header, [`HIRMG:2:2+9942::Login rejected ${fixtureCanary}`]);
    }
    if (request.findSegment('HKIDN')) {
      const identity = request.findSegment<Segment & { customerId: string; systemId: string }>('HKIDN');
      const versions = request.findSegment<Segment & { bpdVersion: number; updVersion: number }>('HKVVB');
      requireFixture(identity?.customerId === userId && versions);
      if (!request.findSegment('HKSYN')) {
        requireFixture(identity.systemId === systemId && versions.bpdVersion === bpdVersion && versions.updVersion === updVersion);
        return reply(header, [accepted]);
      }
      requireFixture(identity.systemId === '0' && versions.bpdVersion === 0 && versions.updVersion === 0);
      const parameter = format === 'MT940' ? 'HIKAZS:7:6+1+1+0+90:N:N' : `HICAZS:7:1+1+1+0+90:N:N:${escapeField(camtFormat)}`;
      return reply(header, [
        accepted, `HISYN:3:4+${systemId}`, `HIBPA:4:3+${bpdVersion}+280:${bankId}+Synthetic bank+1+1+300`,
        `HIPINS:5:1+1+1+0+4:30:8:::${orderId}:N:HKSAL:N`, 'HISALS:6:6+1+1+0', parameter,
        `HIUPA:8:4+${userId}+${updVersion}+0`,
        `HIUPD:9:6+${accountNumber}:01:280:${bankId}+DE00000000000000000041+${userId}+1+EUR+Other synthetic++++${orderId}:1+HKSAL:1`,
        `HIUPD:10:6+${national}+${iban}+${userId}+1+EUR+Synthetic holder++++${orderId}:1+HKSAL:1`,
        `HIKIM:11:2+SYNTHETIC+Private ${fixtureCanary}`,
      ]);
    }
    if (request.findSegment('HKEND')) {
      return reply(header, ['HIRMG:2:2+0100::Dialogue ended']);
    }
    const balanceOrder = request.findSegment('HKSAL');
    if (balanceOrder) {
      return reply(header, [accepted, `HISAL:3:6:${balanceOrder.header.segNr}+${national}+Synthetic+EUR+D:75,32:EUR:20260131:134559+C:1500,00:EUR:20260131:134559`]);
    }
    const order = request.findSegment<RequestOrder>(orderId);
    requireFixture(order?.from && order.to);
    const from = order.from.toISOString().slice(0, 10);
    const to = order.to.toISOString().slice(0, 10);
    const contains = (purchase: Purchase) => purchase.booking >= from && purchase.booking <= to;
    const firstPage = !order.continuationMark;
    requireFixture(firstPage || order.continuationMark === 'PAGE_2');
    if (!firstPage && scenario === 'challenge') {
      return reply(header, [handled, `HIRMS:3:2:${order.header.segNr}+3955::${fixtureCanary}`, `HITAN:4:7+4++APPROVAL+${fixtureCanary}`]);
    }
    if (!firstPage && scenario === 'interrupted') {
      throw new Error(`Synthetic transport interruption ${fixtureCanary}`);
    }
    const hasTwins = scenario !== 'empty' && contains(twin);
    const repeatInRange = scenario === 'repeat' && contains(newBooking);
    const shouldPaginate = hasTwins || scenario === 'challenge' || scenario === 'interrupted';
    const purchases = scenario === 'empty' ? [] : firstPage ? [
      ...(hasTwins ? [twin] : []),
      ...(!shouldPaginate && repeatInRange ? [newBooking] : []),
    ] : [...(hasTwins ? [twin] : []), ...(repeatInRange ? [newBooking] : [])];
    const page = firstPage ? 1 : 2;
    const malformed = scenario === 'parseError';
    const payload = format === 'MT940'
      ? `HIKAZ:4:6:${order.header.segNr}+${binary(mt940(purchases, page, malformed))}+${binary('Noted entries are not booked')}`
      : `HICAZ:4:1:${order.header.segNr}+${iban}+${escapeField(camtFormat)}+${binary(camt(purchases, page, malformed))}`;
    if (firstPage && shouldPaginate && !malformed) {
      return reply(header, [handled, `HIRMS:3:2:${order.header.segNr}+3040::Further entries:PAGE_2`, payload]);
    }
    return reply(header, [accepted, payload.replace(':4:', ':3:')]);
  };
}

export function syntheticReader(scenario: Scenario): ReadAccount {
  return createOfflineReader(syntheticProfile, syntheticBank(scenario));
}
