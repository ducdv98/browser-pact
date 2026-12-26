/**
 * What G6 needs, the evidence format, and the pure function that judges them.
 *
 * Evidence is one file per check, evidence/<item>.json, written with recordEvidence() or
 * `npm run evidence`. The hosted CI run proves the other checks. scripts/check-g6.ts reads both.
 */
import { z } from 'zod';
import { PINNED_CHROME_VERSION } from '../shared/chrome-version.ts';

export type Verdict = 'pass' | 'fail' | 'missing' | 'stale';
export type HostedRun = {
  url: string;
  commit: string;
  conclusion: string;
  jobs: { name: string; conclusion: string }[];
  /** The output of `gh run view --log`; undefined when it could not be read. */
  log: string | undefined;
};
type Outcome = { verdict: Verdict; detail: string };
type CheckResult = Outcome & { id: string; evidence: string };
type EvidenceCheck = {
  os?: 'macOS' | 'Ubuntu' | 'Linux';
  /** Only a result from the benchmark machine and the pinned Chrome counts. */
  benchmark?: boolean;
  /** Each measure needs a median, spread and sample count. */
  repeated?: boolean;
  /** Upper bound of each target, in ms. A measure may be 20% slower. */
  targets?: Record<string, number>;
  exact?: Record<string, number>;
};

export const benchmarkMachine = 'github-hosted ubuntu24 x64';
export const e2ePlatforms = [
  'macos', 'linux-x64-headless', 'linux-x64-openbox', 'linux-x64-wayland',
  'linux-arm64-headless', 'linux-x64-xvfb', 'linux-brave', 'macos-brave',
];

const measurement = z.union([
  z.number().nonnegative(),
  z.string().min(1).max(200),
  z.strictObject({
    median: z.number().nonnegative(), spread: z.number().nonnegative(), samples: z.int().positive(),
  }),
]);
const evidenceSchema = z.strictObject({
  item: z.string(),
  verdict: z.enum(['pass', 'fail']),
  commit: z.string().regex(/^[0-9a-f]{40}(-dirty)?$/),
  date: z.iso.datetime(),
  platform: z.strictObject({
    os: z.string().min(1).max(100), arch: z.string().min(1).max(20),
    node: z.string().regex(/^v\d+\.\d+\.\d+/).max(40), machine: z.string().min(1).max(60),
  }),
  browserVersion: z.string().regex(/\d+\.\d+/).max(100),
  measurements: z.record(z.string().min(1).max(80), measurement),
  source: z.string().min(1).max(300),
});
export type Evidence = z.infer<typeof evidenceSchema>;
export type Measurements = Evidence['measurements'];

export const evidenceChecks = new Map(Object.entries<EvidenceCheck>({
  'benchmark-scripted': {
    benchmark: true, repeated: true,
    targets: {
      overheadMs: 0.75, clickMs: 60, navigatingClickMs: 110, waitMs: 73,
      snapshotMs: 14, typeMs: 60, screenshotMs: 75, taskMs: 2300,
    },
  },
  'benchmark-agent': { benchmark: true, targets: { wallTimeMs: 56_000 }, exact: { checkpoints: 10 } },
  'release-install': {},
  'release-update': {},
  'release-rollback': {},
  'install-macos': { os: 'macOS' },
  'install-ubuntu': { os: 'Ubuntu' },
  'manual-overlay-visuals': { os: 'macOS' },
  'manual-overview-dock': { os: 'macOS' },
  'manual-control': { os: 'macOS' },
  'manual-demo-shop': { os: 'macOS' },
  'manual-claude-session': { os: 'macOS' },
  'manual-demo-video': { os: 'macOS' },
  'manual-site': { os: 'macOS' },
  'gnome-session': { os: 'Linux' },
}));

const ciChecks = new Map<string, (run: HostedRun) => Outcome>([
  ['unit-tests', (run) => jobsPass(run, ['test (ubuntu-24.04)', 'test (macos-15)'])],
  ['e2e-tests', e2ePass],
  ['input-isolation', isolationHolds],
  ['ci-matrix', matrixPasses],
]);

/** The PRD acceptance checklist in its order, then what Phase 6 needs besides it. */
export const gateItems = [
  { title: 'All unit test files pass', checks: ['unit-tests'] },
  { title: 'All end-to-end test files', checks: ['e2e-tests'] },
  { title: 'The input-race measure holds', checks: ['input-isolation'] },
  { title: 'The agent benchmark', checks: ['benchmark-scripted', 'benchmark-agent'] },
  {
    title: 'A release built, attested and published from our repository installs, auto-updates',
    checks: ['release-install', 'release-update', 'release-rollback'],
  },
  { title: 'Doctor passes on a fresh macOS and a fresh Ubuntu machine', checks: ['install-macos', 'install-ubuntu'] },
  {
    title: 'Phase 6: full CI matrix, manual scripts and GNOME session',
    checks: ['ci-matrix', ...[...evidenceChecks.keys()].filter((id) => /^(manual|gnome)-/.test(id))],
  },
];

function outcome(failures: string[], missing: string[], passed: string): Outcome {
  if (failures.length) return { verdict: 'fail', detail: failures.join('; ') };
  if (missing.length) return { verdict: 'missing', detail: missing.join('; ') };
  return { verdict: 'pass', detail: passed };
}

function unsuccessful(jobs: HostedRun['jobs']) {
  return jobs.filter(({ conclusion }) => conclusion !== 'success')
    .map(({ name, conclusion }) => `${name}: ${conclusion || 'no result'}`);
}

function jobsPass(run: HostedRun, names: string[]) {
  const jobs = run.jobs.filter(({ name }) => names.includes(name));
  const missing = names.filter((name) => !jobs.some((job) => job.name === name)).map((name) => `${name}: no such job`);
  return outcome(unsuccessful(jobs), missing, names.join(', '));
}

const e2eJob = /^E2E \((.+), ([1-9]\d*)\/([1-9]\d*)\)$/;

function platformJobs(run: HostedRun, platform: string) {
  return run.jobs.filter(({ name }) => e2eJob.exec(name)?.[1] === platform);
}

function e2ePass(run: HostedRun) {
  const names = e2ePlatforms.flatMap((platform) => {
    const count = Number(e2eJob.exec(platformJobs(run, platform)[0]?.name ?? '')?.[3] ?? 1);
    return Array.from({ length: count }, (_, index) => `E2E (${platform}, ${index + 1}/${count})`);
  });
  const { verdict, detail } = jobsPass(run, names);
  return { verdict, detail: verdict === 'pass' ? e2ePlatforms.join(', ') : detail };
}

function matrixPasses(run: HostedRun) {
  const typecheck = jobsPass(run, ['typecheck (ubuntu-24.04)', 'typecheck (macos-15)']);
  const parts = [typecheck, jobsPass(run, ['test (ubuntu-24.04)', 'test (macos-15)']), e2ePass(run),
    // The checks of G1 to G5.
    jobsPass(run, ['E2E (gates, 1/1)'])];
  const failures = unsuccessful(run.jobs);
  if (!failures.length && run.conclusion !== 'success') failures.push(`run: ${run.conclusion || 'no result'}`);
  const missing = parts.filter(({ verdict }) => verdict === 'missing').map(({ detail }) => detail);
  return outcome(failures, missing, `${run.jobs.length} jobs`);
}

/** The acceptance e2e test reports its counts before it judges them, once per attempt. */
function isolationHolds(run: HostedRun) {
  const failures: string[] = [];
  const missing: string[] = [];
  const passed: string[] = [];
  const lines = run.log?.split('\n') ?? [];
  const pattern = /input-isolation \{"personClicks":(\d+),"personEventsLanded":(\d+),"agentKeys":(\d+),"agentKeysLanded":(\d+)\}/;
  for (const platform of e2ePlatforms) {
    const jobs = platformJobs(run, platform);
    const reports = lines.flatMap((line) => {
      const job = jobs.find(({ name }) => line.startsWith(`${name}\t`));
      const counts = job && pattern.exec(line);
      return counts ? [{ job, counts: counts.slice(1).map(Number) }] : [];
    });
    if (!reports.length) missing.push(`${platform}: no counts in the log`);
    for (const { job, counts: [clicks, landed, keys, keysLanded] } of reports) {
      const text = `${platform}: ${landed} of ${clicks} Person clicks landed, ${keysLanded} of ${keys} Agent keys landed`;
      if (clicks <= 10_000 || landed !== 0 || keys !== 60 || keysLanded !== 60) failures.push(text);
      else if (job.conclusion !== 'success') failures.push(`${text}, but the job ended with ${job.conclusion || 'no result'}`);
      else passed.push(text);
    }
  }
  return outcome(failures, missing, [...new Set(passed)].join('; '));
}

/** What the measurements of a check miss; empty when they meet its targets. */
export function requirementFailures(item: string, measurements: Measurements) {
  const check = evidenceChecks.get(item);
  const failures = Object.entries(measurements).filter(([, value]) => value === 'fail').map(([name]) => `${name} failed`);
  if (!Object.keys(measurements).length) failures.push('nothing is measured');
  for (const [name, target] of Object.entries(check?.targets ?? {})) {
    const value = measurements[name];
    // Multiplying first keeps a limit such as 0.9 exact.
    const limit = target * 120 / 100;
    if (value === undefined || typeof value === 'string') failures.push(`${name} is not measured`);
    else if (typeof value === 'number' && check?.repeated) failures.push(`${name} needs a median, spread and sample count`);
    else {
      const measured = typeof value === 'number' ? value : value.median;
      if (measured > limit) failures.push(`${name} is ${measured}, over its limit of ${limit}`);
    }
  }
  for (const [name, wanted] of Object.entries(check?.exact ?? {})) {
    if (measurements[name] !== wanted) failures.push(`${name} must be ${wanted}`);
  }
  return failures;
}

const privatePatterns: [string, RegExp][] = [
  ['a home path', /\/home\/|\/Users\/|\/root\b|[A-Z]:\\+Users\\/i],
  ['an email address', /[^\s"@]+@[^\s"@]+\.[a-z]{2,}/i],
  ['a token', /\b(?:gh[pousr]_|github_pat_|xox[abprs]-|AKIA|eyJ|npm_|sk-(?=[\w-]{16})|Bearer )\w|\b(?=[a-z_]*\d)\w{32,}/i],
  ['page data', /<\/?[a-z][^>]*>|\bdata:\w+\/|\w:\/\//i],
];

function privateData(value: unknown, privateWords: readonly string[]) {
  // The commit and links to our runs, releases and commits are the only long or linked values.
  const text = JSON.stringify(value)
    .replace(/"commit":"[0-9a-f]{40}(-dirty)?"/, '')
    .replace(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:actions\/runs\/\d+(?:\/job\/\d+)?|releases\/tag\/v\d+\.\d+\.\d+|commit\/[0-9a-f]{40})(?![\w/-])/g, '');
  const found = privatePatterns.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  const word = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu');
  if (privateWords.some((name) => word(name).test(text))) found.push('a user or machine name');
  return found;
}

/** Returns the evidence, or the reason to refuse it. The reason never repeats a value. */
export function parseEvidence(name: string, value: unknown, privateWords: readonly string[]) {
  if (!evidenceChecks.has(name)) return { refused: 'names no check of the gate' };
  const found = privateData(value, privateWords);
  if (found.length) return { refused: `holds private data: ${found.join(', ')}` };
  const parsed = evidenceSchema.safeParse(value);
  if (!parsed.success) {
    const fields = parsed.error.issues.map(({ path, code }) => `${path.join('.') || 'evidence'} (${code})`);
    return { refused: `is malformed: ${fields.join(', ')}` };
  }
  if (parsed.data.item !== name) return { refused: 'is malformed: item differs from the file name' };
  return { evidence: parsed.data };
}

/** Like parseEvidence(), for the text of an evidence file. */
export function readEvidence(name: string, text: string, privateWords: readonly string[]): ReturnType<typeof parseEvidence> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { refused: 'is malformed: not JSON' };
  }
  // A repeated field would hide its first value from the checks of parseEvidence().
  if (text.replace(/\s/g, '') !== JSON.stringify(value).replace(/\s/g, '')) {
    return { refused: 'is malformed: repeated fields, or not as recordEvidence() writes it' };
  }
  return parseEvidence(name, value, privateWords);
}

/** Why a benchmark result does not count: it comes from another machine or browser. */
export function benchmarkFailures({ platform, browserVersion }: Evidence) {
  const failures: string[] = [];
  if (platform.machine !== benchmarkMachine) failures.push(`machine is ${platform.machine}, not ${benchmarkMachine}`);
  if (!browserVersion.includes(PINNED_CHROME_VERSION)) failures.push(`browser is not the pinned Chrome ${PINNED_CHROME_VERSION}`);
  return failures;
}

/** Whether a platform name, such as "Ubuntu 24.04", is the system that a check wants. */
export function fromSystem(name: string, wanted: EvidenceCheck['os']) {
  return wanted === 'Linux' ? !/^(?:macOS|win32)/.test(name) : name.startsWith(wanted ?? '');
}

function judgeEvidence(id: string, text: string, sameCode: ReadonlySet<string>, privateWords: readonly string[]): CheckResult {
  const file = `evidence/${id}.json`;
  const { evidence, refused } = readEvidence(id, text, privateWords);
  if (!evidence) return { id, verdict: 'fail', evidence: file, detail: refused };
  const { commit, platform, measurements, source } = evidence;
  const result = { id, evidence: `${file} (${source})` };
  if (!sameCode.has(commit)) return { ...result, verdict: 'stale', detail: `made for other code, ${commit.slice(0, 7)}${commit.slice(40)}` };

  const { os, benchmark } = evidenceChecks.get(id)!;
  const failures = requirementFailures(id, measurements);
  if (evidence.verdict === 'fail') failures.unshift('recorded as failed');
  if (benchmark) failures.push(...benchmarkFailures(evidence));
  if (!fromSystem(platform.os, os)) failures.push(`platform is ${platform.os}, not ${os}`);
  return { ...result, ...outcome(failures, [], `${evidence.date.slice(0, 10)}, ${platform.os}, ${evidence.browserVersion}`) };
}

export function judge({ files, run, sameCode, privateWords }: {
  /** Every file in evidence/. */
  files: readonly { name: string; text: string }[];
  run: HostedRun | { unreadable: string };
  /** Commits whose shipped and test code equals the code under test. */
  sameCode: ReadonlySet<string>;
  /** Names of this account and machine, which evidence must not hold. */
  privateWords: readonly string[];
}) {
  const texts = new Map(files.map(({ name, text }) => [name.replace(/\.json$/, ''), text]));

  function judgeCheck(id: string): CheckResult {
    const ciCheck = ciChecks.get(id);
    if (!ciCheck) {
      const text = texts.get(id);
      if (text !== undefined) return judgeEvidence(id, text, sameCode, privateWords);
      return { id, verdict: 'missing', evidence: `evidence/${id}.json`, detail: 'no such file' };
    }
    if ('unreadable' in run) return { id, verdict: 'missing', evidence: 'hosted CI', detail: run.unreadable };
    if (!sameCode.has(run.commit)) {
      return { id, verdict: 'stale', evidence: run.url, detail: `ran on other code, ${run.commit.slice(0, 7)}` };
    }
    return { id, evidence: run.url, ...ciCheck(run) };
  }

  const items = gateItems.map(({ title, checks }) => ({ title, checks: checks.map(judgeCheck) }));
  const unknown = [...texts].filter(([id]) => !evidenceChecks.has(id));
  if (unknown.length) {
    items.push({
      title: 'Evidence files that belong to no check',
      checks: unknown.map(([id, text]) => judgeEvidence(id, text, sameCode, privateWords)),
    });
  }
  const order: Verdict[] = ['fail', 'missing', 'stale', 'pass'];
  return items.map((item) => ({
    ...item, verdict: order.find((verdict) => item.checks.some((check) => check.verdict === verdict))!,
  }));
}
