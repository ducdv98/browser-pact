// PROTOTYPE (throwaway): shared output for the Windows probes. Results are also appended to results.txt.
import { appendFileSync } from 'node:fs';
import { release, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('./results.txt', import.meta.url));

export function say(text) {
  console.log(text);
  try { appendFileSync(file, text + '\n'); } catch { /* the second account may not write here */ }
}
export function start(name) {
  say(`\n== ${name} | ${process.platform} ${release()} | node ${process.versions.node} | user ${userInfo().username} | ${new Date().toISOString()}`);
}
export const report = (question, answer) => say(`${question}: ${answer}`);
export async function attempt(question, operation) {
  try {
    const value = await operation();
    report(question, value === undefined ? 'succeeded' : `succeeded (${value})`);
    return true;
  } catch (error) {
    report(question, `failed (${error.code ?? error.message})`);
    return false;
  }
}
