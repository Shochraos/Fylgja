// The colour of a change on the dashboard's cards: positive when it rises,
// negative when it falls, the surrounding text colour when it holds.

export type ChangeTone = 'text-positive' | 'text-negative' | null;

export function changeTone(minor: string): ChangeTone {
  const change = BigInt(minor);
  return change > 0n ? 'text-positive' : change < 0n ? 'text-negative' : null;
}
