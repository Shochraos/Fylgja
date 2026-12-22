/** The earliest day with the lowest known cash. */
export function earliestLowest(
  days: readonly { readonly day: string; readonly cashMinor: bigint | null }[],
): { readonly day: string; readonly amountMinor: bigint } | undefined {
  let lowest: { readonly day: string; readonly amountMinor: bigint } | undefined;
  for (const { day, cashMinor } of days) {
    if (cashMinor !== null && (!lowest || cashMinor < lowest.amountMinor)) lowest = { day, amountMinor: cashMinor };
  }
  return lowest;
}
