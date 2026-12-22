export interface PythonCall {
  readonly python: string;
  readonly module: string;
  readonly input: string;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
}

const maxOutputBytes = 8 * 1024 * 1024;

/** The whole environment of the program. Bun would pass on the server's own, with its password and session key. */
function programEnvironment(): Record<string, string> {
  return { PATH: process.env.PATH ?? '', OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' };
}

function started({ python, module, input, timeoutMs, signal }: PythonCall) {
  return Bun.spawn([python, '-I', '-B', '-m', module], {
    env: programEnvironment(),
    stdin: new TextEncoder().encode(input),
    stdout: 'pipe',
    stderr: 'ignore',
    timeout: timeoutMs,
    maxBuffer: maxOutputBytes,
    signal,
    killSignal: 'SIGKILL',
  });
}

/**
 * Runs one Python module with the input on standard input and returns its standard output. Nothing for a missing program,
 * a non-zero exit, too much output, the time limit or an abort; the last three kill the program. The time limit and an
 * abort also end the wait for an output that a process of the program keeps open.
 */
export async function callPython(call: PythonCall): Promise<string | undefined> {
  if (call.signal.aborted) return undefined;
  const ended = Promise.withResolvers<undefined>();
  const end = () => ended.resolve(undefined);
  const timer = setTimeout(end, call.timeoutMs);
  call.signal.addEventListener('abort', end);
  try {
    const program = started(call);
    const output = new Response(program.stdout).text();
    output.catch(() => undefined);
    return (await program.exited) === 0 ? await Promise.race([output, ended.promise]) : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    call.signal.removeEventListener('abort', end);
  }
}
