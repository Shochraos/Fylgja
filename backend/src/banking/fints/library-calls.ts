export type SdkCall = <T>(call: () => T) => T;

export const untracked: SdkCall = (call) => call();

export interface LibraryCalls {
  readonly sdk: SdkCall;
  readonly viaLibrary: <T>(call: () => T | Promise<T>) => Promise<T>;
  readonly thrownByLibrary: (error: unknown) => boolean;
}

export function trackLibraryCalls(): LibraryCalls {
  let libraryThrow: { readonly value: unknown } | undefined;
  const sdk: SdkCall = (call) => {
    try {
      return call();
    } catch (error) {
      libraryThrow = { value: error };
      throw error;
    }
  };
  const viaLibrary = async <T>(call: () => T | Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      libraryThrow = { value: error };
      throw error;
    }
  };
  const thrownByLibrary = (error: unknown): boolean => libraryThrow !== undefined && Object.is(libraryThrow.value, error);
  return { sdk, viaLibrary, thrownByLibrary };
}
