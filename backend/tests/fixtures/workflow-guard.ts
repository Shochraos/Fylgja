const secretExpression = /\$\{\{[^}]*\bsecrets\b/;
const syntheticVerifier = 'bun run --no-env-file verify:fints --mode=synthetic </dev/null';
const allowedImport =
  /(?<=^|\s)--entrypoint live-check(?:\s+-(?:(?!live-check)\S)+(?:\s+"(?:(?!live-check)[^"])*")?)*\s+app\s+import(?=\s|$)/g;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseWorkflow(text: string): unknown {
  return Bun.YAML.parse(text);
}

function inspectText(text: string, found: Set<string>): void {
  if (secretExpression.test(text)) found.add('secret reference');
  if (text.replaceAll(allowedImport, '').includes('live-check')) found.add('live-check');
}

function walk(value: unknown, found: Set<string>): void {
  if (typeof value === 'string') inspectText(value, found);
  else if (Array.isArray(value)) for (const item of value) walk(item, found);
  else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'secrets') found.add('secrets key');
      inspectText(key, found);
      walk(item, found);
    }
  }
}

export function forbiddenWorkflowText(text: string): string[] {
  const found = new Set<string>();
  walk(parseWorkflow(text), found);
  return [...found];
}

export function runsSyntheticVerifier(text: string): boolean {
  const workflow = parseWorkflow(text);
  const jobs = isRecord(workflow) ? workflow.jobs : undefined;
  const backend = isRecord(jobs) ? jobs.backend : undefined;
  const steps = isRecord(backend) ? backend.steps : undefined;
  return Array.isArray(steps) && steps.some((step) => isRecord(step) && step.run === syntheticVerifier);
}
