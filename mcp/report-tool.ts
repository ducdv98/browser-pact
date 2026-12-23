import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  realpathSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { z } from 'zod';
import { maskUrl } from '../shared/credential-mask.ts';
import { resolveStateFolder } from '../shared/identity.ts';
import type { PanelReport } from '../shared/protocol.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import { Blocks } from './blocks.ts';
import { fail } from './engine.ts';
import type { Engine, NetRecord, TabState } from './engine.ts';
import { checkHostPath } from './evaluation-file.ts';
import { classifyRequest, createReport, REPORT_ACTION_LIMIT, REPORT_STEP_LIMIT } from './report.ts';
import type { ReportAction, ReportCapture, ReportDraft, ReportFields, ReportRequest, ReportStep } from './report.ts';
import { tools } from './tool-schemas.ts';

export const browserReport = tools.find((tool) => tool.name === 'browser_report')!;
type ReportInput = z.output<typeof browserReport.inputSchema>;
type Draft = ReturnType<typeof createReport>;
type RequestBodies = Pick<ReportRequest, 'postData' | 'responseBody'>;

interface OpenStep {
  startedAt: number;
  actions: ReportAction[];
  bodies: Map<string, RequestBodies>;
  screenshotUnavailable?: boolean;
}

interface TabReport {
  id: number;
  stepTimes: number[];
  draft: Draft;
  state?: TabState;
  current?: OpenStep;
  actionCount: number;
  screenshots: Map<number, string>;
  publishTimer?: ReturnType<typeof setTimeout>;
  completed: Set<string>;
}

function reportFields({ title, bugId, environment, preconditions, expected, actual, attempts, hypothesis }: ReportInput) {
  const fields = { title, bugId, environment, preconditions, expected, actual, attempts, hypothesis };
  if (title !== undefined && !title.trim()) fail('BAD_REQUEST', 'Pass a report title.');
  if (attempts && (attempts.reproduced < 0 || attempts.total < attempts.reproduced)) {
    fail('BAD_REQUEST', 'Attempts must satisfy 0 ≤ reproduced ≤ total.');
  }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<ReportFields>;
}

function stepTitle({ title, how, expect }: ReportStep) {
  if (!title.trim() || title.length > 200 || (how?.length ?? 0) > 1000 || (expect?.length ?? 0) > 500) {
    fail('BAD_REQUEST', 'Pass a step title of 1–200 characters, with how up to 1000 and expect up to 500 characters.');
  }
}

function capturedRequests(report: TabReport, before = Number.POSITIVE_INFINITY) {
  const { state, current } = report;
  if (!state || !current) return [];
  return [...state.net].filter(([, record]) => record.startedAt >= current.startedAt && record.startedAt < before);
}

function requestDetails(requestId: string, record: NetRecord): ReportRequest {
  return {
    requestId, url: record.url, method: record.method, type: record.type, status: record.status,
    statusText: record.statusText, failure: record.failure, ms: record.ms,
    requestHeaders: record.headers, responseHeaders: record.responseHeaders, postData: record.postData, mimeType: record.mimeType,
  };
}

function currentCapture(report: TabReport): ReportCapture {
  const { current, draft } = report;
  if (!current) return {};
  return {
    actions: current.actions,
    requests: capturedRequests(report).map(([id, record]) => ({ ...requestDetails(id, record), ...current.bodies.get(id) })),
    screenshot: report.screenshots.has(draft.stepCount) ? `step-${draft.stepCount}.png` : undefined,
  };
}

const PANEL_VIEW_BYTES = 192 * 1024;
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export function panelReportView(draft: ReportDraft, revision: number): PanelReport {
  const { title, hypothesis, attempts } = draft;
  const steps = draft.steps.map(({ title, how, expect, actions, notes, requests, keyRequests }) => ({
    title, how, expect, actions, notes,
    requests: requests.map(({ method, url, status, ms, purpose, count }) => ({ method, url, status, ms, purpose, count })),
    keyRequests: keyRequests.filter(({ fields }) => fields?.length).map(({ method, url, fields }) => ({ method, url, fields })),
  }));
  const view: PanelReport = { revision, report: { title, hypothesis, attempts, steps } };
  if (jsonBytes(view) <= PANEL_VIEW_BYTES) return view;
  const header = { title: title.slice(0, 200), hypothesis: hypothesis.slice(0, 1000), attempts };
  const perStep = Math.floor((PANEL_VIEW_BYTES - jsonBytes(header) - 256) / Math.max(steps.length, 1));
  return { revision, shortened: true, report: { ...header, steps: steps.map((step) => {
    const limited: PanelReport['report']['steps'][number] = {
      title: step.title.slice(0, 200), how: step.how?.slice(0, 200), expect: step.expect?.slice(0, 100),
      keyRequests: [], requests: [], actions: [], notes: [],
    };
    let space = perStep - jsonBytes(limited) - 1;
    function include<T>(source: T[], target: T[]) {
      for (const value of source) {
        const cost = jsonBytes(value) + 1;
        if (cost > space) continue;
        target.push(value);
        space -= cost;
      }
    }
    include(step.keyRequests, limited.keyRequests);
    include(step.actions, limited.actions);
    include(step.notes, limited.notes);
    include(step.requests, limited.requests);
    return limited;
  }) } };
}

async function optionalFile(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

export function openReportDirectory(folder: string, path = folder) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const close = () => closeSync(fd);
  try {
    const { dev, ino } = fstatSync(fd, { bigint: true });
    const matches = (info: { dev: bigint; ino: bigint }) => info.dev === dev && info.ino === ino;
    if (process.platform === 'linux') {
      const anchor = `/proc/self/fd/${fd}/`;
      if (realpathSync(anchor) !== folder || !matches(lstatSync(anchor, { bigint: true }))) {
        fail('BAD_REQUEST', 'The report folder changed while it was being opened.');
      }
      return { close, folder, within: <T>(operation: (base: string) => T) => operation(anchor) };
    }
    // On systems without traversable descriptor paths, the working directory pins the inode.
    // Keep this scope synchronous and verify it against the original descriptor before writing.
    function within<T>(operation: (base: string) => T) {
      const previous = process.cwd();
      process.chdir(folder);
      try {
        if (realpathSync('.') !== folder || !matches(statSync('.', { bigint: true }))) {
          fail('BAD_REQUEST', 'The report folder changed while it was being opened.');
        }
        return operation('.');
      } finally {
        process.chdir(previous);
      }
    }
    within(() => undefined);
    return { close, folder, within };
  } catch (error) {
    close();
    throw error;
  }
}

async function reportDirectory(dir: string | undefined, title: string) {
  if (dir === undefined) {
    const root = join(resolveStateFolder(homedir(), process.env), 'reports');
    await mkdir(root, { mode: 0o700, recursive: true });
    if (!(await lstat(root)).isDirectory()) fail('BAD_REQUEST', 'The reports folder must be a directory.');
    const parent = openReportDirectory(join(await realpath(dirname(root)), basename(root)));
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const name = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'report';
      return parent.within((base) => {
        const created = mkdtempSync(join(base, `${stamp}-${name}-`));
        return openReportDirectory(join(parent.folder, basename(created)), created);
      });
    } finally {
      parent.close();
    }
  }
  if (!isAbsolute(dir)) fail('BAD_REQUEST', 'Pass an absolute path for the report folder.');
  await checkHostPath(dir, 'write');

  // Pin the existing ancestor, then create and open each missing directory through its parent.
  const missing: string[] = [];
  let base = dir;
  while (!await optionalFile(base)) {
    const name = basename(base);
    if (name === '.' || name === '..' || base === dirname(base)) fail('BAD_REQUEST', 'Pass a valid report folder.');
    missing.unshift(name);
    base = dirname(base);
  }
  let pinned = openReportDirectory(await realpath(base));
  try {
    await checkHostPath(pinned.folder, 'write');
    for (const name of missing) {
      const folder = join(pinned.folder, name);
      await checkHostPath(folder, 'write');
      const next = pinned.within((base) => {
        const child = join(base, name);
        try {
          mkdirSync(child, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
        return openReportDirectory(folder, child);
      });
      pinned.close();
      pinned = next;
    }
    return pinned;
  } catch (error) {
    pinned.close();
    throw error;
  }
}

export async function saveReport(dir: string | undefined, draft: ReturnType<Draft['render']>, screenshots: Map<number, string>) {
  let directory: Awaited<ReturnType<typeof reportDirectory>> | undefined;
  try {
    directory = await reportDirectory(dir, draft.report.title);
    const files: [string, string | Buffer][] = [
      ['report.md', draft.markdown], ['report.json', JSON.stringify(draft.report, null, 2) + '\n'],
      ...[...screenshots].map(([n, data]): [string, Buffer] => [`step-${n}.png`, Buffer.from(data, 'base64')]),
    ];
    directory.within((base) => {
      const written: string[] = [];
      try {
        for (const [name, data] of files) {
          const file = join(base, name);
          const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
          written.push(file);
          try { writeFileSync(fd, data); } finally { closeSync(fd); }
        }
      } catch (error) {
        for (const path of written) {
          try { unlinkSync(path); } catch (cleanupError) { console.warn('Could not roll back a report file', cleanupError); }
        }
        throw error;
      }
    });
    return { dir: directory.folder };
  } catch (error) {
    if (error instanceof ProtocolFailure) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') fail('BAD_REQUEST', 'The destination already contains a report file. Choose another folder.');
    fail('BAD_REQUEST', `Could not export the report${code ? ` (${code})` : ''}.`);
  } finally {
    directory?.close();
  }
}

const actions = {
  browser_click: ['click', 'clicked'], browser_hover: ['hover', 'hovered'], browser_type: ['type', 'typed'],
  browser_press: ['press', 'pressed'], browser_scroll: ['scroll', 'scrolled'], browser_select: ['select', 'selected'],
  browser_navigate: ['navigate', 'url'], browser_drag: ['drag', 'dragged'], browser_upload: ['upload', 'uploaded'],
  browser_dialog: ['dialog', 'accepted'],
} as const;

function recordedAction([op, key]: typeof actions[keyof typeof actions], args: Record<string, unknown>, result: unknown): ReportAction {
  const firstBlock = result instanceof Blocks ? result.blocks[0] : undefined;
  const receipt = (firstBlock?.type === 'text' ? JSON.parse(firstBlock.text) : result) as Record<string, unknown>;
  let detail: string;
  switch (op) {
    case 'navigate':
      if (args.reload) return { op: 'Reload the page', detail: '' };
      detail = maskUrl(String(receipt[key] ?? args.url ?? ''));
      break;
    case 'type': detail = `${receipt[key]} characters${args.target ? ` into ${args.target}` : ''}`; break;
    case 'dialog': detail = receipt[key] ? 'accepted' : 'dismissed'; break;
    case 'drag': detail = `${receipt.dragged} to ${receipt.to}`; break;
    case 'upload': detail = `${(args.files as string[]).length} file(s) to ${args.target}`; break;
    default: detail = [receipt[key], args.target].find((value): value is string => typeof value === 'string') ?? '';
  }
  return { op, detail: detail.slice(0, 300) };
}

export function createReportTool(engine: Engine, onTimelineChange?: (tabId: number) => void) {
  const { broker } = engine;
  const reports = new Map<number, TabReport>();
  const pending = new Map<number, Promise<unknown>>();
  let connection = 0;
  let reportId = 0;
  let revision = 0;

  function serialize<T>(tabId: number, operation: () => Promise<T>) {
    const before = pending.get(tabId) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(operation).finally(() => {
      if (pending.get(tabId) === next) pending.delete(tabId);
    });
    pending.set(tabId, next);
    return next;
  }

  function requireReport(tabId: number) {
    const report = reports.get(tabId);
    if (!report) return fail('BAD_REQUEST', 'Start a report on this tab first.');
    return report;
  }

  function requireLive(report: TabReport) {
    if (report.draft.frozen) fail('BAD_REQUEST', 'This report is frozen. Start a new report to continue.');
    broker.runContext?.signal.throwIfAborted();
  }

  function publish(tabId: number, state: TabReport) {
    const report = panelReportView(state.draft.toJson(currentCapture(state)), ++revision);
    onTimelineChange?.(tabId);
    // Panel delivery is independent of the draft, including when the extension has just disconnected.
    void broker.outsideRun(() => broker.request('panel.report', { tabId, report }, 2_000))
      .catch((error) => console.warn('Could not update the panel report', error));
  }

  async function copyReport(tabId: number, requestId: string) {
    const report = requireReport(tabId);
    const markdown = report.draft.toMarkdown(currentCapture(report));
    // Even with JSON escapes, a chunk is comfortably below the broker's line limit.
    const size = 16_000;
    for (let offset = 0; offset < markdown.length; offset += size) {
      const chunk = markdown.slice(offset, offset + size);
      await broker.request('panel.report-copy', { tabId, requestId, chunk, done: offset + size >= markdown.length }, 2_000);
    }
  }

  async function start(tabId: number, fields: ReportFields) {
    const startedOn = connection;
    const state = await engine.ensureTab(tabId);
    const [{ name: agent }, page, version] = await Promise.all([
      broker.request<{ name: string }>('spaces.list', {}),
      engine.evaluate<{ url: string; width: number; height: number; userAgent: string }>(tabId,
        '({url: location.href, width: innerWidth, height: innerHeight, userAgent: navigator.userAgent})'),
      engine.cdp<{ product?: string }>(tabId, 'Browser.getVersion').catch(() => undefined),
    ]);
    if (startedOn !== connection) fail('EXTENSION_NOT_CONNECTED', 'The browser connection was lost.');
    broker.runContext?.signal.throwIfAborted();
    const [product, release] = (version?.product ?? '').split('/');
    const browserName = broker.browser.name ?? product;
    const userAgentVersion = /\bEdg\/(\d+)/.exec(page.userAgent)?.[1]
      ?? /\b(?:Headless)?Chrome\/(\d+)/.exec(page.userAgent)?.[1];
    const major = release?.split('.')[0] || userAgentVersion;
    const browser = `${browserName || 'Unknown browser'}${major ? ` ${major}` : ''}`;
    const draft = createReport(fields, {
      browser, agent, date: new Date().toISOString(), startPage: page.url, viewport: { width: page.width, height: page.height },
    });
    const report: TabReport = {
      id: ++reportId, stepTimes: [], draft, state, actionCount: 0, screenshots: new Map(), completed: new Set(),
    };
    reports.set(tabId, report);
    publish(tabId, report);
    return { ok: true };
  }

  async function requestBodies(tabId: number, id: string, record: NetRecord, waitForFinish = false): Promise<RequestBodies> {
    if (id !== record.id) return {};
    const request = <T>(method: string) => broker.request<T>('cdp', {
      tabId, method, params: { requestId: id }, sessionId: record.sessionId, deadlineMs: 2_000,
    }, 3_000).catch(() => undefined);
    const post = record.hasPostData && record.postData === undefined
      ? request<{ postData: string; base64Encoded?: boolean }>('Network.getRequestPostData') : undefined;
    if (waitForFinish) {
      const deadline = performance.now() + 500;
      while (record.finishedAt === undefined && performance.now() < deadline) {
        await delay(25, undefined, { signal: broker.runContext?.signal });
      }
    }
    const response = record.finishedAt !== undefined && !record.failure
      ? request<{ body: string; base64Encoded: boolean }>('Network.getResponseBody') : undefined;
    const [postData, body] = await Promise.all([post, response]);
    return {
      ...(postData && !postData.base64Encoded && { postData: postData.postData }),
      ...(body && !body.base64Encoded && { responseBody: body.body }),
    };
  }

  async function evidence(tabId: number, report: TabReport, before: number) {
    const records = capturedRequests(report, before);
    const deadline = performance.now() + 1_000;
    while (performance.now() < deadline && records.some(([, record]) =>
      record.finishedAt === undefined && record.respondedAt === undefined && classifyRequest(record) === 'list')) {
      await delay(25, undefined, { signal: broker.runContext?.signal });
      requireLive(report);
    }
    const shot = await broker.request<{ data: string }>('screenshot', { tabId, format: 'png', includeOverlay: false }, 35_000);
    requireLive(report);
    const bodies = new Map(report.current?.bodies);
    const listed = records.filter(([, record]) => classifyRequest(record) === 'list');
    for (let i = 0; i < listed.length; i += 8) {
      await Promise.all(listed.slice(i, i + 8).map(async ([id, record]) => {
        bodies.set(id, { ...bodies.get(id), ...await requestBodies(tabId, id, record) });
      }));
      requireLive(report);
    }
    const requests = records.map(([id, record]) => ({ ...requestDetails(id, record), ...bodies.get(id) }));
    return { screenshot: shot.data, requests, bodies };
  }

  async function addStep(tabId: number, step: ReportStep) {
    stepTitle(step);
    const report = requireReport(tabId);
    requireLive(report);
    const { draft, current } = report;
    const n = draft.stepCount;
    if (n >= REPORT_STEP_LIMIT) fail('BAD_REQUEST', `A report can contain at most ${REPORT_STEP_LIMIT} steps.`);
    const boundary = performance.now();
    const captured = current && await evidence(tabId, report, boundary);
    requireLive(report);
    const closedStep = draft.addStep(step, captured && {
      actions: current?.actions, requests: captured.requests, screenshot: `step-${n}.png`,
    });
    if (captured) report.screenshots.set(n, captured.screenshot);
    report.stepTimes.push(performance.timeOrigin + boundary);
    report.current = { startedAt: boundary, actions: [], bodies: new Map() };
    publish(tabId, report);
    return { closedStep };
  }

  async function exportReport(tabId: number, report: TabReport, dir?: string) {
    if (dir !== undefined) await checkHostPath(dir, 'write');
    const { current, draft } = report;
    if (current && !draft.frozen) {
      try {
        const captured = await evidence(tabId, report, performance.now());
        current.bodies = captured.bodies;
        report.screenshots.set(draft.stepCount, captured.screenshot);
        publish(tabId, report);
      } catch (error) {
        if (!draft.frozen) {
          if (!(error instanceof ProtocolFailure) || error.code !== 'USER_IN_CONTROL') throw error;
          if (!current.screenshotUnavailable) {
            draft.addNote({ note: 'Closing screenshot unavailable because the Person took control.' });
            current.screenshotUnavailable = true;
          }
          report.screenshots.delete(draft.stepCount);
          publish(tabId, report);
        }
      }
    }
    return saveReport(dir, draft.render(currentCapture(report)), report.screenshots);
  }

  function freeze(report: TabReport) {
    clearTimeout(report.publishTimer);
    report.draft.freeze(currentCapture(report));
    report.state = undefined;
    report.current = undefined;
  }

  function freezeReport() {
    connection++;
    for (const report of reports.values()) freeze(report);
  }

  broker.on('event', (event) => {
    if (event.type === 'tab-closed' || event.type === 'tab-removed') {
      const report = reports.get(event.tabId);
      if (report) freeze(report);
    }
    if (event.type === 'panel' && event.action === 'save-report') {
      void serialize(event.tabId, () => exportReport(event.tabId, requireReport(event.tabId)))
        .catch((error) => console.warn('Could not save panel evidence', error));
    }
    if (event.type === 'panel-report-copy') {
      void copyReport(event.tabId, event.requestId).catch((error) => console.warn('Could not send the copied report', error));
    }
    if (event.type === 'cdp' && (event.method === 'Network.loadingFinished' || event.method === 'Network.loadingFailed')) {
      const report = reports.get(event.tabId);
      const id = event.params.requestId;
      if (!report?.current || typeof id !== 'string' || !report.state?.net.has(id)) return;
      report.completed.add(id);
      report.publishTimer ??= setTimeout(() => {
        report.publishTimer = undefined;
        const ids = [...report.completed];
        report.completed.clear();
        void serialize(event.tabId, async () => {
          if (reports.get(event.tabId) !== report || report.draft.frozen) return;
          const updated = await Promise.all(ids.map((id) => refreshRequest(event.tabId, report, id)));
          if (!report.draft.frozen && updated.some(Boolean)) publish(event.tabId, report);
        }).catch((error) => console.warn('Could not refresh report requests', error));
      }, 100);
    }
  });

  async function refreshRequest(tabId: number, report: TabReport, id: string, waitForFinish = false) {
    const { current, draft } = report;
    const record = report.state?.net.get(id);
    if (!current || !record || classifyRequest(record) === 'ignore') return false;
    const bodies = draft.hasRequestClaim(id) ? await requestBodies(tabId, id, record, waitForFinish) : {};
    if (record.startedAt >= current.startedAt) {
      if (Object.keys(bodies).length) current.bodies.set(id, { ...current.bodies.get(id), ...bodies });
      return classifyRequest(record) === 'list' || draft.hasRequestClaim(id);
    }
    return draft.refreshClosedRequest({ ...requestDetails(id, record), ...bodies });
  }

  const handle = (args: ReportInput) => serialize(args.tabId, async () => {
    const { tabId, action, title, step, how, expect, requestId, purpose, fields, note, dir } = args;
    if (action === 'start') {
      if (!title) return fail('BAD_REQUEST', 'Pass a report title.');
      return start(tabId, { ...reportFields(args), title });
    }
    if (action === 'step') {
      if (step === undefined) return fail('BAD_REQUEST', 'Pass a step title.');
      return addStep(tabId, { title: step, how, expect });
    }
    const report = requireReport(tabId);
    const { draft } = report;
    if (action === 'get') return draft.render(currentCapture(report));
    if (action === 'export') return exportReport(tabId, report, dir);
    requireLive(report);
    if (action === 'update') draft.update(reportFields(args));
    else {
      draft.addNote({ requestId, purpose, fields, note }, currentCapture(report));
      if (requestId !== undefined) await refreshRequest(tabId, report, requestId, true);
    }
    if (!draft.frozen) publish(tabId, report);
    return { ok: true };
  });

  // The run hook and the report tool use the same step validation and capture path.
  const stepFromScript = (tabId: number, step: ReportStep) => serialize(tabId, () => addStep(tabId, step));

  function observeAction(name: string, input: unknown) {
    if (!Object.hasOwn(actions, name)) return;
    const args = input as Record<string, unknown>;
    const tabId = args.tabId as number;
    const report = reports.get(tabId);
    const current = report?.current;
    if (!report || !current) return;
    return (result: unknown) => {
      if (reports.get(tabId) !== report || report.current !== current || report.actionCount >= REPORT_ACTION_LIMIT) return;
      current.actions.push(recordedAction(actions[name as keyof typeof actions], args, result));
      report.actionCount++;
      publish(tabId, report);
    };
  }

  function recordingTimeline(tabId: number) {
    const report = reports.get(tabId);
    if (!report) return [];
    return report.draft.toJson(currentCapture(report)).steps.map(({ title, requests, keyRequests }, index) => {
      const keys = new Set(keyRequests.map(({ requestId }) => requestId));
      const priority = (row: (typeof requests)[number]) => Number(row.requestIds.some((id) => keys.has(id)));
      return {
        key: `${report.id}:${index}`,
        at: report.stepTimes[index],
        title,
        requests: requests.toSorted((a, b) => priority(b) - priority(a))
          .map(({ method, url, status, purpose }) => ({ method, url, status, purpose })),
      };
    });
  }

  return { handle, freezeReport, stepFromScript, observeAction, recordingTimeline };
}
