// The month tile's small line: the projected cash at the end of each day as
// steps, on one scale shared by every tile so their lines compare. Chart
// coordinates are whole minor units as numbers, exact below 2^53.

/** The cash a tile draws: where the month starts and each projected day's end, oldest first. */
export interface TileCash {
  readonly month: string;
  readonly cashStartMinor: string;
  readonly cashByDayMinor: readonly string[];
}

/** The vertical range every tile shares, in minor units. */
export interface TileScale {
  readonly low: number;
  readonly high: number;
}

/** The line in a box `width` wide and `tileLineHeight` high. */
export interface TileLine {
  readonly width: number;
  readonly path: string;
}

export const tileLineHeight = 20;

/** Room above and below the line, so the stroke stays inside the box. */
const inset = 1;

const valuesOf = ({ cashStartMinor, cashByDayMinor }: TileCash) => [cashStartMinor, ...cashByDayMinor].map(Number);

/** From the lowest to the highest cash of every month. */
export function tileScale(months: readonly TileCash[]): TileScale {
  const values = months.flatMap(valuesOf);
  return { low: Math.min(...values), high: Math.max(...values) };
}

function daysIn(month: string): number {
  const [year = 0, number = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 0)).getUTCDate();
}

const rounded = (value: number) => Math.round(value * 1000) / 1000;

/**
 * One column per day of the month plus one for the start, each value drawn
 * flat over its day's column. The projected days are the month's last ones,
 * so in the current month the line starts at today and leaves the past empty.
 */
export function tileLine(cash: TileCash, { low, high }: TileScale): TileLine {
  const days = daysIn(cash.month);
  const values = valuesOf(cash);
  const span = high - low;
  const yOf = (value: number) => rounded(span === 0 ? tileLineHeight / 2 : inset + ((high - value) / span) * (tileLineHeight - 2 * inset));
  const first = days - cash.cashByDayMinor.length;
  const path = values
    .map((value, index) => {
      const column = first + index;
      return `${index === 0 ? `M${column} ` : 'V'}${yOf(value)}H${column + 1}`;
    })
    .join('');
  return { width: days + 1, path };
}
