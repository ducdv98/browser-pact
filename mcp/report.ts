import { STATUS_CODES } from 'node:http';
import { contentType, maskBody, maskCredentials, maskUrl } from '../shared/credential-mask.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';

export const REPORT_STEP_LIMIT = 60;
export const REPORT_ACTION_LIMIT = 200;
const KEY_REQUEST_LIMIT = 5;
const BODY_LIMIT = 3000;

export interface ReportFields {
  title: string;
  bugId?: string;
  environment?: string;
  preconditions?: string[];
  expected?: string;
  actual?: string;
  attempts?: { reproduced: number; total: number };
  hypothesis?: string;
}

export interface ReportEnvironment {
  browser: string;
  viewport: { width: number; height: number };
  date: string;
  startPage: string;
  agent: string;
}

export interface ReportStep { title: string; how?: string; expect?: string }
export interface ReportAction { op: string; detail: string }
export interface ReportRequest {
  requestId: string;
  method: string;
  url: string;
  type?: string;
  status?: number;
  statusText?: string;
  failure?: string;
  ms?: number;
  requestHeaders?: Record<string, unknown>;
  responseHeaders?: Record<string, unknown>;
  mimeType?: string;
  postData?: string;
  responseBody?: string;
}

export interface ReportCapture {
  requests?: ReportRequest[];
  actions?: ReportAction[];
  screenshot?: string;
}

interface ComparedField { name: string; expected?: string; actual?: string; note?: string }
export interface ReportNote { requestId?: string; purpose?: string; fields?: ComparedField[]; note?: string }
interface RequestClaim { purpose?: string; fields?: ComparedField[]; note?: string }
interface RequestRow {
  requestId: string;
  requestIds: string[];
  method: string;
  url: string;
  type?: string;
  status: number | string;
  ms?: number;
  count: number;
  purpose?: string;
}

interface StepState {
  description: ReportStep;
  notes: string[];
  requestClaims: Map<string, RequestClaim>;
  capture?: ReportCapture;
}

const ignored = new Set(['ping', 'cspviolationreport', 'preflight']);
const listed = new Set(['document', 'xhr', 'fetch']);
const assetNames: Record<string, [string, string]> = {
  image: ['image', 'images'], script: ['script', 'scripts'], stylesheet: ['style', 'styles'],
  font: ['font', 'fonts'], media: ['media resource', 'media resources'],
};
const curlHeaders = new Set(['content-type', 'accept', 'accept-language', 'origin', 'referer']);
const isRead = (method: string) => method === 'GET' || method === 'HEAD';
const masked = <T>(value: T) => maskCredentials(value) as T;
const badReport = (message: string): never => { throw new ProtocolFailure({ code: 'BAD_REQUEST', message }); };

export function classifyRequest(request: Pick<ReportRequest, 'type' | 'method' | 'status' | 'failure'>) {
  const type = request.type?.toLowerCase() ?? '';
  if (ignored.has(type)) return 'ignore';
  if (listed.has(type) || !isRead(request.method) || request.failure !== undefined || (request.status ?? 0) >= 400) return 'list';
  return 'count';
}

function bodyPreview(body: string | undefined, type?: string) {
  const safe = maskBody(body, type);
  return safe === undefined ? undefined : Array.from(safe).slice(0, BODY_LIMIT).join('');
}

function maskCapture({ requests, actions, screenshot }: ReportCapture, actionsLeft: number): ReportCapture {
  return {
    requests: requests?.map(({ postData, responseBody, ...request }) => ({
      ...masked(request),
      postData: bodyPreview(postData, contentType(request.requestHeaders)),
      responseBody: bodyPreview(responseBody, contentType(request.responseHeaders) ?? request.mimeType),
    })),
    actions: actions?.slice(0, actionsLeft).map(masked),
    screenshot,
  };
}

function comparedValue(name: string, value: string | undefined) {
  if (value === undefined) return undefined;
  return masked({ name, value }).value.replace(/[A-Za-z0-9_./+-]{24,}={0,2}/g, (token) => `${token.slice(0, 8)}…`);
}

function requestClaim({ purpose, fields, note }: ReportNote): RequestClaim {
  return {
    purpose: masked(purpose), note: masked(note),
    fields: fields?.map(({ name, expected, actual, note }) => ({
      name: masked(name), expected: comparedValue(name, expected), actual: comparedValue(name, actual), note: masked(note),
    })),
  };
}

function summarizeRequests(requests: ReportRequest[], claims: Map<string, RequestClaim>) {
  const rows: RequestRow[] = [];
  const repeated = new Map<string, RequestRow>();
  const resources = new Map<string, number>();
  for (const request of requests) {
    const { requestId, method, url, type, status, failure, ms } = request;
    const category = classifyRequest(request);
    if (category === 'ignore') continue;
    const claim = claims.get(requestId);
    if (category === 'count' && !claim) {
      const name = type?.toLowerCase() ?? 'other';
      const group = Object.hasOwn(assetNames, name) ? name : 'other';
      resources.set(group, (resources.get(group) ?? 0) + 1);
      continue;
    }
    const displayedStatus = failure === undefined ? status ?? 'pending' : `failed: ${failure}`;
    const signature = JSON.stringify([method, url, displayedStatus, request.postData]);
    const existing = repeated.get(signature);
    if (existing) {
      existing.count++;
      existing.requestIds.push(requestId);
      existing.purpose ??= claim?.purpose;
    } else {
      const row = { requestId, requestIds: [requestId], method, url, type, status: displayedStatus, ms, count: 1, purpose: claim?.purpose };
      if (isRead(method)) repeated.set(signature, row);
      rows.push(row);
    }
  }
  return { rows, resources: Object.fromEntries(resources) };
}

function replay({ method, url, requestHeaders, postData }: ReportRequest) {
  const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  const lines = [`curl -X ${quote(method)} ${quote(url)}`];
  for (const [name, value] of Object.entries(requestHeaders ?? {})) {
    const header = name.toLowerCase();
    if (typeof value === 'string' && (curlHeaders.has(header) || header.startsWith('x-'))) {
      lines.push(`  -H ${quote(`${name}: ${value}`)}`);
    }
  }
  lines.push(`  -b ${quote('<your session cookies>')}`);
  if (postData !== undefined) lines.push(`  --data-raw ${quote(postData)}`);
  return lines.join(' \\\n');
}

function stepView(step: StepState, capture: ReportCapture = {}) {
  const { requests = [], actions = [], screenshot } = capture;
  const { rows, resources } = summarizeRequests(requests, step.requestClaims);
  const keyRequests = requests.flatMap((request) => {
    const claim = step.requestClaims.get(request.requestId);
    return claim ? [{ ...request, ...claim, curl: replay(request) }] : [];
  });
  return { ...step.description, notes: [...step.notes], actions, screenshot, requests: rows, resources, keyRequests };
}

export type ReportDraft = ReturnType<ReturnType<typeof createReport>['toJson']>;

const line = (value: string) => value.replace(/\r?\n|\r/g, ' ');
const cell = (value: string | undefined) => line(value ?? '').replaceAll('|', '\\|');
const ticks = (value: string, minimum: number) => '`'.repeat(Math.max(minimum, ...(value.match(/`+/g) ?? []).map((run) => run.length + 1)));
const inline = (value: string) => {
  const fence = ticks(value, 1);
  const pad = value.startsWith('`') || value.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${value}${pad}${fence}`;
};
const fenced = (value: string, language = '') => {
  const fence = ticks(value, 3);
  return `${fence}${language}\n${value}\n${fence}`;
};

function requestLabel({ url, method }: Pick<ReportRequest, 'url' | 'method'>) {
  let path = url;
  try {
    const parsed = new URL(url);
    path = `${parsed.pathname}${parsed.search}`;
  } catch { /* Keep the recorded URL if it has no URL components. */ }
  return `${line(method)} ${line(path)}`;
}

function renderMarkdown({ title, bugId, environment, preconditions, expected, actual, attempts, hypothesis, captured, steps }: ReportDraft) {
  const { browser, viewport, date, startPage, agent } = captured;
  const { reproduced, total } = attempts;
  const lines = [
    `# ${bugId ? `${line(bugId)} · ` : ''}${line(title)}`,
    [`**Reproduced ${reproduced}/${total}**`, environment && line(environment), line(browser),
      `${viewport.width}×${viewport.height}`, date.replace('T', ' ').slice(0, 16)].filter(Boolean).join(' · '),
    '', `Start page: ${line(startPage)}`, '', '## Before you start',
    ...preconditions.map((condition) => `- ${line(condition)}`), '',
    '## Expected', expected, '## Actual', actual, '## Steps to reproduce',
  ];
  steps.forEach((step, index) => {
    const n = index + 1;
    lines.push(`### ${n}. ${line(step.title)}`);
    if (step.how) lines.push(step.how);
    else for (const { op, detail } of step.actions) lines.push(`- ${line(op)}${detail ? ` ${line(detail)}` : ''}`);
    if (step.expect) lines.push(`Expect: ${step.expect}`);
    if (step.screenshot) lines.push(`![After step ${n}](${step.screenshot})`);
    if (step.requests.length) {
      lines.push('| Request | Status | Time | What it does |', '|---|---|---|---|');
      for (const row of step.requests) {
        const count = row.count > 1 ? ` ×${row.count}` : '';
        lines.push(`| ${inline(cell(requestLabel(row)))}${count} | ${cell(String(row.status))} | ${row.ms === undefined ? '' : `${row.ms} ms`} | ${cell(row.purpose)} |`);
      }
    }
    const counts = Object.entries(step.resources).map(([key, count]) =>
      `${count} ${(assetNames[key] ?? ['other resource', 'other resources'])[count === 1 ? 0 : 1]}`);
    if (counts.length) lines.push(`_+ ${counts.join(', ')}_`);
    for (const note of step.notes) lines.push(`Note: ${note}`);
    lines.push('');
  });
  if (lines.at(-1) !== '') lines.push('');
  lines.push('## Key requests');
  steps.forEach(({ keyRequests }, index) => {
    for (const request of keyRequests) {
      const status = request.failure === undefined ? request.status ?? 'pending' : `failed: ${request.failure}`;
      const statusText = request.status === undefined ? '' : request.statusText || STATUS_CODES[request.status] || '';
      lines.push(`### ${inline(requestLabel(request))} → ${line(String(status))} (step ${index + 1})`);
      if (request.purpose) lines.push(`What it does: ${request.purpose}`);
      if (request.fields?.length) {
        lines.push('| Field | Expected | Actual | Note |', '|---|---|---|---|');
        for (const { name, expected, actual, note } of request.fields) {
          lines.push(`| ${cell(name)} | ${cell(expected)} | ${cell(actual)} | ${cell(note)} |`);
        }
      }
      if (request.note) lines.push(`Note: ${request.note}`);
      if (request.postData !== undefined) lines.push('Request body:', fenced(request.postData));
      lines.push(`Response: ${line([status, statusText].filter(Boolean).join(' '))}`);
      if (request.responseBody !== undefined) lines.push(fenced(request.responseBody));
      lines.push('Replay (add your own session cookies):', fenced(request.curl, 'sh'), '');
    }
  });
  if (lines.at(-1) !== '') lines.push('');
  lines.push('## Likely cause (hypothesis)', hypothesis,
    `_Not verified; seen in ${reproduced} of ${total} attempts. For a developer to confirm._`,
    '---', `Captured with browser-pact. Requests, statuses, timings and screenshots were recorded by browser-pact; the step descriptions, API notes, expected values and the likely cause were written by ${line(agent)}. Credentials in headers, cookies and token fields are masked.`, '');
  return lines.join('\n');
}

export function createReport(fields: ReportFields, capturedEnvironment: ReportEnvironment) {
  let metadata = {
    environment: '', preconditions: [] as string[], expected: '', actual: '', hypothesis: '',
    attempts: { reproduced: 0, total: 0 }, ...masked(fields),
  };
  const captured = { ...masked(capturedEnvironment), startPage: maskUrl(capturedEnvironment.startPage) };
  const steps: StepState[] = [];
  let actionsUsed = 0;
  let frozen = false;

  function requireMutable() {
    if (frozen) badReport('This report was frozen when the browser connection was lost. Start a new report to continue.');
  }

  function toJson(current: ReportCapture = {}) {
    return structuredClone({
      ...metadata, captured, frozen,
      steps: steps.map((step, index) => stepView(step, step.capture ?? (index === steps.length - 1
        ? maskCapture(current, REPORT_ACTION_LIMIT - actionsUsed) : undefined))),
    });
  }

  return {
    get stepCount() { return steps.length; },
    get frozen() { return frozen; },
    addStep(step: ReportStep, previous: ReportCapture = {}) {
      requireMutable();
      if (steps.length >= REPORT_STEP_LIMIT) badReport(`A report can contain at most ${REPORT_STEP_LIMIT} steps.`);
      const closing = steps.at(-1);
      if (closing) {
        closing.capture = maskCapture(previous, REPORT_ACTION_LIMIT - actionsUsed);
        actionsUsed += closing.capture.actions?.length ?? 0;
      }
      steps.push({ description: masked(step), notes: [], requestClaims: new Map() });
      return closing && structuredClone(stepView(closing, closing.capture));
    },
    addNote(note: ReportNote, current: ReportCapture = {}) {
      requireMutable();
      const last = steps.at(-1);
      if (note.requestId === undefined) {
        if (!last || !note.note?.trim()) return badReport('Open a report step and pass a note.');
        last.notes.push(masked(note.note));
        return;
      }
      const { requestId } = note;
      const step = steps.findLast((step) => (step.capture ?? (step === last ? current : undefined))?.requests?.some(
        (request) => request.requestId === requestId && classifyRequest(request) !== 'ignore',
      ));
      if (!step) return badReport('No captured request with that requestId belongs to a report step.');
      if (!step.requestClaims.has(requestId) && step.requestClaims.size >= KEY_REQUEST_LIMIT) {
        badReport(`A report step can contain at most ${KEY_REQUEST_LIMIT} key requests.`);
      }
      const claim = Object.fromEntries(Object.entries(requestClaim(note)).filter(([, value]) => value !== undefined));
      step.requestClaims.set(requestId, { ...step.requestClaims.get(requestId), ...claim });
    },
    hasRequestClaim(requestId: string) {
      return steps.some((step) => step.requestClaims.has(requestId));
    },
    refreshClosedRequest(request: ReportRequest) {
      if (frozen) return false;
      const requests = steps.findLast((step) => step.capture?.requests?.some(({ requestId }) =>
        requestId === request.requestId))?.capture?.requests;
      if (!requests) return false;
      const index = requests.findIndex(({ requestId }) => requestId === request.requestId);
      const updated = maskCapture({ requests: [request] }, 0).requests![0];
      requests[index] = {
        ...updated,
        postData: updated.postData ?? requests[index].postData,
        responseBody: updated.responseBody ?? requests[index].responseBody,
      };
      return true;
    },
    update(fields: Partial<ReportFields>) {
      requireMutable();
      metadata = { ...metadata, ...masked(fields) };
    },
    freeze(current: ReportCapture = {}) {
      if (frozen) return;
      const last = steps.at(-1);
      if (last) last.capture = maskCapture(current, REPORT_ACTION_LIMIT - actionsUsed);
      frozen = true;
    },
    toJson,
    toMarkdown(current?: ReportCapture) { return renderMarkdown(toJson(current)); },
    render(current?: ReportCapture) {
      const report = toJson(current);
      return { report, markdown: renderMarkdown(report) };
    },
  };
}
