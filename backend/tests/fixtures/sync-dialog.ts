import type { FinTSTransport, Segment } from 'lib-fints';
import { CustomerMessage, Message } from 'lib-fints';
import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow } from '../../src/banking/fints/fake-ing-bank';
import { createIngReader } from '../../src/banking/fints/ing-reader';
import { ingFinTsUrl } from '../../src/banking/fints/ing-transport';

export type BusinessOrder = 'HKSPA' | 'HKKAZ' | 'HKCAZ' | 'HKSAL' | 'HKTAB';
type Header = Segment & { dialogId: string; msgNr: number };

export const dialogsOf = (seen: readonly string[]) =>
  seen.reduce<string[][]>((dialogs, request) => {
    if (request === 'HKSYN' || request === 'HKIDN') dialogs.push([request]);
    else dialogs.at(-1)?.push(request);
    return dialogs;
  }, []);

async function recordedRequests(scenario: IngScenario, format: 'mt940' | 'camt') {
  const bank = fakeIngBank(scenario, format);
  const requests: string[] = [];
  const exchange: FinTSTransport = async (url, wire) => {
    requests.push(wire);
    return bank.exchange(url, wire);
  };
  await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  return requests;
}

function requestWith(requests: readonly string[], segmentId: string) {
  const request = requests.find((wire) => wire.includes(`'${segmentId}:`));
  if (!request) throw new Error('fixture request not found');
  return request;
}

export function headerOf(wire: string) {
  const header = Message.decode(wire).findSegment<Header>('HNHBK');
  if (!header) throw new Error('fixture header not found');
  return header;
}

function tanMediaRequest(dialogId: string) {
  const message = new CustomerMessage(dialogId, 2);
  message.sign(280, '50010517', fakeIng.userId, fakeIng.pin, 'FAKE-ING-SYSTEM');
  const order = { header: { segId: 'HKTAB', segNr: 0, version: 5 }, mediaType: 0, mediaClass: 'A' };
  message.addSegment(order);
  return message.encode();
}

export async function orderInSynchronizationDialog(order: BusinessOrder) {
  const scenario = order === 'HKSPA' ? 'sepa-refresh' : 'initial';
  const format = order === 'HKCAZ' ? 'camt' : 'mt940';
  const requests = await recordedRequests(scenario, format);
  const bank = fakeIngBank(scenario, format);
  const opened = await bank.exchange(ingFinTsUrl, requestWith(requests, 'HKSYN'));
  const dialogId = headerOf(opened).dialogId;
  const request = order === 'HKTAB' ? tanMediaRequest(dialogId) : requestWith(requests, order);
  const sent = headerOf(request);
  const reply = await bank.exchange(ingFinTsUrl, request);
  return { sent, reply, seen: bank.seen };
}

export async function businessOrderBundledIntoSynchronization() {
  const requests = await recordedRequests('sepa-refresh', 'mt940');
  const opener = Message.decode(requestWith(requests, 'HKSYN'));
  const order = Message.decode(requestWith(requests, 'HKSPA')).findSegment('HKSPA');
  if (!order) throw new Error('fixture order not found');
  const message = new CustomerMessage('0', 1);
  message.sign(280, '50010517', fakeIng.userId, fakeIng.pin, '0');
  for (const id of ['HKIDN', 'HKVVB', 'HKSYN']) {
    const segment = opener.findSegment(id);
    if (!segment) throw new Error('fixture segment not found');
    message.addSegment(segment);
  }
  message.addSegment(order);
  const request = message.encode();
  const bank = fakeIngBank('sepa-refresh', 'mt940');
  const reply = await bank.exchange(ingFinTsUrl, request);
  return { sent: headerOf(request), reply, seen: bank.seen, request };
}
