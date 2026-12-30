import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { findFirefox, PROFILE_FOLDER, profileUse } from '../firefox/profile.ts';
import { resolveStateFolder } from '../shared/identity.ts';
import type { CommandResult } from './install.ts';

export interface SignInContext {
  platform: string;
  userHome: string;
  env: NodeJS.ProcessEnv;
}

const failed = (message: string): CommandResult => ({ exitCode: 1, stdout: '', stderr: message + '\n' });

/** Opens the browser-pact profile without remote control, so that the Person can sign in. */
export async function runSignIn(argv: string[], context: SignInContext): Promise<CommandResult> {
  try {
    const { values, positionals } = parseArgs({
      args: argv, options: { home: { type: 'string' } }, allowPositionals: true, strict: true,
    });
    if (context.platform !== 'linux') return failed('Firefox support needs Linux.');
    if (positionals.length > 1) return failed('Give at most one web address.');
    const [address = 'about:blank'] = positionals;
    if (address !== 'about:blank' && !/^https?:\/\//i.test(address)) {
      return failed('Give a web address that starts with http:// or https://.');
    }
    if (!context.env.DISPLAY && !context.env.WAYLAND_DISPLAY) return failed('No display found. Run this inside the desktop session.');
    const home = resolve(values.home ?? resolveStateFolder(context.userHome, context.env));
    const profile = join(home, PROFILE_FOLDER);
    if (!lstatSync(profile, { throwIfNoEntry: false })?.isDirectory()) {
      return failed(`There is no browser-pact profile in ${home}. Run \`npm run install:host -- --browser firefox\` first.`);
    }
    const use = profileUse(profile);
    if (use === 'remote') return failed('Firefox is open for Agents with the browser-pact profile. Close its windows, then run this again.');
    if (use) return failed('The browser-pact profile is already open in a Firefox window.');

    const env = { ...context.env };
    delete env.NODE_DEBUG;
    const child = spawn(findFirefox(home, context.env), ['--no-remote', '--profile', profile, address],
      { detached: true, env, stdio: 'ignore' });
    const early = new Promise<string>((done) => {
      child.once('error', (error) => done(error.message));
      child.once('exit', (code) => done(`it exited with code ${code}`));
    });
    child.unref();
    const reason = await Promise.race([early, delay(1_500, undefined, { ref: true })]);
    if (reason !== undefined) return failed(`Firefox could not be opened: ${reason}.`);
    return {
      exitCode: 0, stderr: '',
      stdout: 'Opened Firefox with the browser-pact profile, without remote control.\n'
        + 'Sign in to the sites the Agent needs, then close every window of this Firefox. '
        + 'Agents cannot use Firefox while it is open.\n',
    };
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}
