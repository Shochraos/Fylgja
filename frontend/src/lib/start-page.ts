import type { Me } from './session';

// The account's start page: the view a page load of the app at `/` opens.

export type StartPage = Me['preferences']['startPage'];
export type StartPagePath = '/' | '/categories' | '/forecast';

const startPagePaths: Readonly<Record<StartPage, StartPagePath>> = {
  dashboard: '/',
  categories: '/categories',
  forecast: '/forecast',
};

export function startPagePath(startPage: StartPage): StartPagePath {
  return startPagePaths[startPage];
}

/** The first location the signed-in app shows in a page load. */
export interface EntryLocation {
  readonly pathname: string;
  /** The `error` a failed OIDC link adds to `/`; the dashboard shows it. */
  readonly error: unknown;
}

/**
 * Where the app goes instead of the entry location, or `null` to stay: a load
 * at `/` opens the start page, unless it carries a failed link's error, which
 * only the dashboard shows.
 */
export function startPageRedirect(entry: EntryLocation, startPage: StartPage): Exclude<StartPagePath, '/'> | null {
  if (entry.pathname !== '/' || entry.error !== undefined) return null;
  const path = startPagePath(startPage);
  return path === '/' ? null : path;
}
