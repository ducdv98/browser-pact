// Launcher-time recovery: undoes an update switch whose watchdog died, then exits.
import { resolveStateFolder } from '../shared/identity.ts';
import { homedir } from 'node:os';
import { recoverInterruptedSwitch } from './update-switch.ts';

const home = resolveStateFolder(homedir(), process.env);
await recoverInterruptedSwitch({ home, now: Date.now }).catch((error: unknown) => {
  process.stderr.write(`Recovery failed: ${error instanceof Error ? error.message : String(error)}\n`);
});
