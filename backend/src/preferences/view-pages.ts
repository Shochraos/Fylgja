export const viewPages = ['dashboard', 'categories'] as const;

export type ViewPage = (typeof viewPages)[number];
