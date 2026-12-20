import crypto from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

const home = process.env.BROWSER_PACT_HOME;
if (!home) throw new Error('Token comparison observer requires BROWSER_PACT_HOME.');
const tokenPath = join(home, 'token');

// Observe the real comparison in the child and record only matching test cases.
const compare = crypto.timingSafeEqual;
crypto.timingSafeEqual = (left, right) => {
  const result = compare(left, right);
  if (!existsSync(tokenPath)) return result;
  const token = readFileSync(tokenPath, 'utf8').trim();
  const wrongToken = token === 'ab'.repeat(32) ? 'cd'.repeat(32) : 'ab'.repeat(32);
  const a = Buffer.from(left.buffer, left.byteOffset, left.byteLength);
  const b = Buffer.from(right.buffer, right.byteOffset, right.byteLength);
  for (const encoding of ['utf8', 'hex'] as const) {
    const expected = Buffer.from(token, encoding);
    const candidate = Buffer.from(result ? token : wrongToken, encoding);
    if ((a.equals(expected) && b.equals(candidate)) || (b.equals(expected) && a.equals(candidate))) {
      appendFileSync(join(home, 'token-compared'), result ? 'equal\n' : 'different\n');
      break;
    }
  }
  return result;
};
syncBuiltinESMExports();
