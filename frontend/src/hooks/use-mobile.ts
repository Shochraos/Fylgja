import { useMediaQuery } from './use-media-query';

/** Below `md` (768 px), where the sidebar becomes a sheet. */
export function useIsMobile(): boolean {
  return useMediaQuery('(max-width: 47.99rem)');
}
