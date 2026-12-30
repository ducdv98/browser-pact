/**
 * The installed Broker of the current version, with the real updater on a release and a clock of the test's own. No
 * release or signing service is contacted.
 */
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createUpdater } from '../../../broker/updater.ts';
import { resolveStateFolder } from '../../../shared/identity.ts';
import { fakeGitHub, fakeVerifier, githubRelease, minute, now, policy } from '../../unit/g5-fixtures.ts';

const home = resolveStateFolder(homedir(), process.env);
const version = basename(readlinkSync(join(home, 'current')));
const { startBroker } = await import(pathToFileURL(join(home, 'versions', version, 'broker.mjs')).href);
const offered = readFileSync(join(home, 'test-release/version'), 'utf8');
const gitHub = fakeGitHub({ release: githubRelease(offered), tarball: readFileSync(join(home, 'test-release/tarball')) });
const started = Date.now();

const broker = await startBroker({
  home, standalone: true, tickMs: 200,
  updater: createUpdater({
    home, version, nodeVersion: process.versions.node, policy, fetch: gitHub.fetchAsset, verifyBundle: fakeVerifier,
    // The first check is due half a minute after the start. The test says when that time has passed.
    now: () => now + Date.now() - started + (existsSync(join(home, 'test-release/due')) ? minute : 0),
    log: (message) => process.stderr.write(message + '\n'),
    startWatchdog: async () => {},
  }),
});
process.stdin.once('end', () => void broker.close());
