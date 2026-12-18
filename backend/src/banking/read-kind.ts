export const readKinds = ['sync', 'import'] as const;

export type ReadKind = (typeof readKinds)[number];
