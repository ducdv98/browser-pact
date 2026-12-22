import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { codeChanged, privateWords } from './evidence.ts';
import { judge } from './g6-checks.ts';
import type { HostedRun } from './g6-checks.ts';

type ListedRun = { databaseId: number; headSha: string; status: string; event: string };

function gh(...args: string[]) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 180_000, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** The newest finished full run for this code, else the newest finished full run. */
function chooseRun() {
  const listed: ListedRun[] = JSON.parse(gh('run', 'list', '--workflow', 'ci.yml', '--limit', '100',
    '--json', 'databaseId,headSha,status,event'));
  // A pull request run tests a merge commit and not the commit it names.
  const finished = listed.filter(({ status, event }) => status === 'completed' && event !== 'pull_request');
  return (finished.find(({ headSha }) => !codeChanged(headSha)) ?? finished[0])?.databaseId.toString();
}

function readRun(named: string | undefined): HostedRun | { unreadable: string } {
  try {
    const id = named ?? chooseRun();
    if (!id) return { unreadable: 'no finished full CI run' };
    const run = JSON.parse(gh('run', 'view', id, '--json', 'url,headSha,status,conclusion,event,workflowName,jobs'));
    if (run.workflowName !== 'CI' || run.event === 'pull_request') return { unreadable: `run ${id} is not a full CI run` };
    if (run.status !== 'completed') return { unreadable: `run ${id} has not finished` };
    const jobs = (run.jobs as HostedRun['jobs']).map(({ name, conclusion }) => ({ name, conclusion }));
    let log: string | undefined;
    try {
      log = gh('run', 'view', id, '--log');
    } catch {
      console.error(`The log of run ${id} could not be read`);
    }
    return { url: run.url, commit: run.headSha, conclusion: run.conclusion, jobs, log };
  } catch (error) {
    const reason = error instanceof Error ? error.message.trim().replace(/\s+/g, ' ') : String(error);
    return { unreadable: `the hosted run could not be read: ${reason}` };
  }
}

const { values } = parseArgs({ options: { run: { type: 'string' } } });
const run = readRun(values.run);
const files = globSync('evidence/*.json').sort().map((file) => ({
  name: file.slice(join('evidence', '').length + 1), text: readFileSync(file, 'utf8'),
}));
const commits = new Set(files.flatMap(({ text }) => /"commit":\s*"([0-9a-f]{40})"/.exec(text)?.[1] ?? []));
if ('commit' in run) commits.add(run.commit);
const items = judge({
  files, run, privateWords: privateWords(),
  sameCode: new Set([...commits].filter((commit) => !codeChanged(commit))),
});

const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
console.log(`G6 for ${head}${codeChanged(head) ? ' with uncommitted code changes' : ''}`);
for (const [index, { title, verdict, checks }] of items.entries()) {
  console.log(`\n${verdict.toUpperCase().padEnd(8)}${index + 1}. ${title}`);
  for (const check of checks) {
    console.log(`  ${check.verdict.padEnd(8)}${check.id.padEnd(24)}${check.evidence}`);
    if (check.detail) console.log(`${' '.repeat(34)}${check.detail}`);
  }
}
const passed = items.filter(({ verdict }) => verdict === 'pass').length;
console.log(`\n${passed} of ${items.length} items pass`);
if (passed !== items.length) process.exitCode = 1;
