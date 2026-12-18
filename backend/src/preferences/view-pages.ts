export const viewPages = ['dashboard', 'categories', 'forecast'] as const;

export type ViewPage = (typeof viewPages)[number];
