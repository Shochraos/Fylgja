export const manualAccountKinds = ['checking', 'savings', 'securities', 'creditCard', 'cash'] as const;

export type ManualAccountKind = (typeof manualAccountKinds)[number];

export function manualAccountKindOf(value: unknown): ManualAccountKind | null {
  return manualAccountKinds.find((kind) => kind === value) ?? null;
}
