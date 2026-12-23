/** What the models of `ml/` take beside their interpreter. */
export interface PythonModelOptions {
  readonly log: (line: string) => void;
  readonly timeoutMs?: number;
}

export function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
