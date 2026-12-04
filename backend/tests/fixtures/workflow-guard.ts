const secretExpression = /\$\{\{[^}]*\bsecrets\b/;
const syntheticVerifier = 'bun run --no-env-file verify:fints --mode=synthetic </dev/null';
const importOption = String.raw`(?:-T|--rm|--user \d+:\d+|-v "(?:(?!live-check)[^"])*"|-v '(?:(?!live-check)[^'])*')`;
const allowedImport = new RegExp(
  String.raw`(?<=^|\s)--entrypoint live-check(?:\s+${importOption})*\s+app\s+import\s+--file=(?:(?!live-check)\S)+(?=\s|$)`,
  'g',
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseWorkflow(text: string): unknown {
  return Bun.YAML.parse(text);
}

function inspectText(text: string, found: Set<string>, isRun: boolean): void {
  if (secretExpression.test(text)) found.add('secret reference');
  const checked = isRun ? text.replaceAll(allowedImport, '') : text;
  if (checked.includes('live-check')) found.add('live-check');
}

function walk(value: unknown, found: Set<string>, isRun = false): void {
  if (typeof value === 'string') inspectText(value, found, isRun);
  else if (Array.isArray(value)) for (const item of value) walk(item, found);
  else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'secrets') found.add('secrets key');
      inspectText(key, found, false);
      walk(item, found, key === 'run');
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
