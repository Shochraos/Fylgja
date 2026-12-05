export const runKinds = ['listing', 'sync'] as const;

export type RunKind = (typeof runKinds)[number];
