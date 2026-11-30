import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createIngTransport } from '../src/banking/fints/ing-transport';
import { runLiveCheck } from '../src/live-check/command';

if (import.meta.main) {
  try {
    process.exitCode = await runLiveCheck({
      args: process.argv.slice(2),
      env: process.env,
      home: homedir(),
      cwd: process.cwd(),
      repoRoot: realpathSync(fileURLToPath(new URL('../../', import.meta.url))),
      terminal: process.stdin,
      stdoutIsTty: process.stdout.isTTY === true,
      out: (line) => console.log(line),
      err: (text) => {
        process.stderr.write(text);
      },
      exchange: () => createIngTransport(),
      clock: () => new Date(),
    });
  } catch {
    process.stderr.write('live-check failed. No banking details were printed.\n');
    process.exitCode = 1;
  }
}
