import { createContext } from 'react';

/**
 * Where focus goes when a dialog closes and whatever opened it is gone (a
 * removed row) or never kept focus (a button that was busy while the dialog
 * opened). A page section provides it, usually by focusing its heading;
 * without a provider, Radix keeps its own behaviour.
 */
export const FocusReturnContext = createContext<(() => void) | undefined>(undefined);
