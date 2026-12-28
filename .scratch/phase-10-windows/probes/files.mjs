// PROTOTYPE (throwaway). Question: can plain Node keep file writes safe, and replace versions for updates?
//   node files.mjs
import { execFileSync, spawn } from 'node:child_process';
import {
  closeSync, constants, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { attempt, report, start } from './common.mjs';

start('files');
const home = process.cwd();
const root = realpathSync(mkdtempSync(join(homedir(), '.bp-probe-')));
const dir = (...parts) => { const path = join(root, ...parts); mkdirSync(path, { recursive: true }); return path; };
// Another process does the renaming, as an attacker would.
const renameElsewhere = (from, to) => execFileSync(process.execPath, ['-e', 'require("fs").renameSync(process.argv[1], process.argv[2])', from, to], { stdio: 'pipe' });
const swap = (question, from) => attempt(question, () => {
  try { renameElsewhere(from, `${from}-moved`); } catch (error) { throw new Error(/E(PERM|BUSY|ACCES)/.exec(String(error.stderr))?.[0] ?? 'refused'); }
  renameElsewhere(`${from}-moved`, from);
  return 'BAD: the folder moved';
});

report('constants', `O_NOFOLLOW=${constants.O_NOFOLLOW} O_DIRECTORY=${constants.O_DIRECTORY}`);
const target = dir('a', 'b', 'target');
process.chdir(target);
await swap('move the folder while it is the working directory', target);
await swap('move its parent', join(root, 'a', 'b'));
await swap('move its grandparent', join(root, 'a'));
process.chdir(home);

await attempt('open a folder for a handle', () => {
  const fd = openSync(target, 'r');
  const a = fstatSync(fd, { bigint: true });
  const b = statSync(target, { bigint: true });
  closeSync(fd);
  return `dev/ino match=${a.dev === b.dev && a.ino === b.ino} ino=${a.ino}`;
});

const outside = dir('outside');
const junction = join(root, 'junction');
await attempt('make a junction without admin rights', () => symlinkSync(outside, junction, 'junction'));
if (existsSync(junction)) {
  report('lstat sees the junction as a link', lstatSync(junction).isSymbolicLink());
  report('realpath resolves the junction', realpathSync(junction) === outside);
}
await attempt('make a file symlink without admin rights', () => {
  writeFileSync(join(outside, 'real.txt'), 'x');
  symlinkSync(join(outside, 'real.txt'), join(root, 'link.txt'), 'file');
});
await attempt('hard link count is reported', () => {
  writeFileSync(join(root, 'one'), 'x');
  linkSync(join(root, 'one'), join(root, 'two'));
  return `nlink=${statSync(join(root, 'one')).nlink}`;
});
report('who can read a new file in the profile', '\n' + (process.platform === 'win32'
  ? execFileSync('icacls', [join(root, 'one')]).toString().trim() : 'skipped (not Windows)'));

// Update and rollback: what stays locked while a version is running?
const version = dir('versions', '1.0.0');
writeFileSync(join(version, 'run.mjs'), 'setInterval(() => {}, 1000); console.log("up");\n');
const child = spawn(process.execPath, [join(version, 'run.mjs')], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve) => child.stdout.once('data', resolve));
await attempt('rename a version folder that is running', () => { renameSync(version, `${version}-old`); renameSync(`${version}-old`, version); });
writeFileSync(join(root, 'current.txt'), '1.0.0');
writeFileSync(join(root, 'next.txt'), '1.0.1');
const reader = openSync(join(root, 'current.txt'), 'r');
await attempt('replace the version pointer file while it is open', () => renameSync(join(root, 'next.txt'), join(root, 'current.txt')));
closeSync(reader);
child.kill('SIGKILL');
await new Promise((resolve) => child.once('close', resolve));
rmSync(root, { recursive: true, force: true });
