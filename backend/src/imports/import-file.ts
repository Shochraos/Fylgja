/** One booked row of a bank export file, in the bank-neutral shape the importer stores. */
export interface ImportRow {
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountMinor: bigint;
  /** The account balance after this row, as the file states it. */
  readonly balanceMinor: bigint;
  readonly currency: string;
  readonly description?: string;
  readonly counterparty?: string;
}

/** A bank export file that passed every check of its format profile. */
export interface ImportFile {
  /** Without spaces, upper-cased. */
  readonly iban: string;
  readonly from: string;
  readonly to: string;
  readonly currency: string;
  /** The balance at the end of `to`. */
  readonly closingMinor: bigint;
  /** Oldest first. */
  readonly rows: readonly ImportRow[];
}

export type FileRefusal = 'importUnreadable' | 'importCurrencyMismatch';

export type ParseResult =
  | { readonly kind: 'parsed'; readonly file: ImportFile }
  | { readonly kind: 'refused'; readonly reason: FileRefusal };

/** A bank's format profile: reads the raw bytes of one export file for an account in `accountCurrency`. */
export type ImportFormat = (bytes: Uint8Array, accountCurrency: string) => ParseResult;
