import { normalisedIdentity, type PayeeBooking } from './payment-key';

/** What a model sees of a booking: its texts, whether money leaves, and the bit length of the amount. */
export interface Question {
  readonly text: string;
  readonly out: boolean;
  readonly size: number;
}

/** A booking, or several alike, of which the user has said what they are. */
export interface LabelledExample extends Question {
  /** The name without the direction, so that no model is tested on a shop whose purchase or refund it has learned. */
  readonly payee: string;
  readonly label: string;
  readonly weight: number;
}

export interface AskedBooking {
  readonly id: string;
  readonly question: Question;
}

/** The likeliest label, with a confidence from 0 to 1. */
export interface LabelledAnswer {
  readonly label: string;
  readonly confidence: number;
}

/** The answers by booking ID. */
export type LabelledAnswers = ReadonlyMap<string, LabelledAnswer>;

function bitLength(amountMinor: bigint): number {
  if (amountMinor === 0n) return 0;
  return (amountMinor < 0n ? -amountMinor : amountMinor).toString(2).length;
}

export function questionOf({ amountMinor, counterparty, description }: PayeeBooking): Question {
  const texts = [counterparty, description].map((text) => normalisedIdentity(text ?? ''));
  return { text: texts.filter((text) => text !== '').join(' '), out: amountMinor < 0n, size: bitLength(amountMinor) };
}
