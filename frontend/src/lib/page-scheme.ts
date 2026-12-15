import { createIsomorphicFn, getGlobalStartContext } from '@tanstack/react-start';
import { type ColourScheme, isColourScheme } from './colour-schemes';

/**
 * The colour scheme `<html>` carries. On the server it is the request's
 * scheme cookie (`src/server.ts`); in the browser it is the attribute already
 * on the page, so hydration keeps what the server sent and later renders keep
 * what the app set since.
 */
export const pageScheme = createIsomorphicFn()
  .server((): ColourScheme | undefined => getGlobalStartContext()?.scheme)
  .client((): ColourScheme | undefined => {
    const scheme = document.documentElement.dataset.scheme;
    return scheme !== undefined && isColourScheme(scheme) ? scheme : undefined;
  });
