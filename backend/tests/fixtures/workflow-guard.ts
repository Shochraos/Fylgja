const secretReference = /secrets\s*[.[]/;
const secretInheritance = /secrets\s*:\s*inherit/;
const syntheticVerifier = /^\s*(?:-\s*)?run:\s*bun run --no-env-file verify:fints --mode=synthetic\b/m;

export function forbiddenWorkflowText(text: string): string[] {
  const found: string[] = [];
  if (secretReference.test(text)) found.push('secret reference');
  if (secretInheritance.test(text)) found.push('secret inheritance');
  if (text.includes('live-check')) found.push('live-check');
  return found;
}

export function runsSyntheticVerifier(text: string): boolean {
  return syntheticVerifier.test(text);
}
