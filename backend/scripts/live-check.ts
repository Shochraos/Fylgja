import { createIngTransport } from '../src/banking/fints/ing-transport';
import { runLiveCheck } from '../src/live-check/command';
import { clearDatabaseClientEnvironment } from '../src/storage/database-client-environment';

if (import.meta.main) {
  clearDatabaseClientEnvironment();
  try {
    process.exitCode = await runLiveCheck({
      args: process.argv.slice(2),
      env: process.env,
      cwd: process.cwd(),
      terminal: process.stdin,
      stdoutIsTty: process.stdout.isTTY === true,
      out: (line) => console.log(line),
      err: (text) => {
        process.stderr.write(text);
      },
      exchange: () => createIngTransport(),
      clock: () => new Date(),
      sleep: (ms) => Bun.sleep(ms),
    });
  } catch {
    process.stderr.write('live-check failed. No banking details were printed.\n');
    process.exitCode = 1;
  }
}
