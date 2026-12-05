export const accountKinds = ['checking', 'savings', 'creditCard'] as const;

export type AccountKind = (typeof accountKinds)[number];

export function accountKindOf(value: unknown): AccountKind | null {
  return accountKinds.find((kind) => kind === value) ?? null;
}
