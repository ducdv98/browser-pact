import { readFile } from 'node:fs/promises';
import { verifyRelease } from '../broker/update-verify.ts';

// The same code the updater runs, so a release the updater would refuse is never published.
export { verifyRelease };

export async function verifyReleaseFiles(tarballPath: string, bundlePath: string, tag: string) {
  return verifyRelease({ tarball: await readFile(tarballPath), bundle: await readFile(bundlePath), tag });
}
