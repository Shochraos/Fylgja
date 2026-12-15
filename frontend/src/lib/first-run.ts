import type { Overview } from './dashboard-reads';

/**
 * Whether the dashboard is in its first run: the user sees no item at all, no
 * bank group (a held login or an account another user syncs), no manual
 * account and nothing shared. A co-owner without a login of their own sees
 * figures, not the first run.
 */
export function isFirstRun(overview: Overview): boolean {
  return overview.banks.length === 0 && overview.manual.every(({ items }) => items.length === 0) && overview.shared.length === 0;
}
