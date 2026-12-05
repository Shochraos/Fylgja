const depotNumberDigits = 10;

export function paddedDepotNumber(depotNumber: string): string | undefined {
  return /^\d{1,10}$/.test(depotNumber) ? depotNumber.padStart(depotNumberDigits, '0') : undefined;
}

export function sameDepotNumber(left: string, right: string): boolean {
  return (paddedDepotNumber(left) ?? left) === (paddedDepotNumber(right) ?? right);
}
