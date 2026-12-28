import { debuggerApi, pendingTabUrl } from '#extension-platform';
import { contentType, decodeText, maskBody, maskCredentials, maskUrl } from '../../../shared/credential-mask.ts';
import { isLocalUrl } from '../../../shared/local-url.ts';
import type { JsonObject } from '../../../shared/protocol.ts';
import { ProtocolFailure } from '../../../shared/protocol-error.ts';
import type { ConsoleRow, NetworkDetail, NetworkRow, PanelTraffic } from '../panel/messages.ts';
import type { DebuggerSessions } from './debugger-sessions.ts';
import type { SpaceTab } from './spaces.ts';

const networkLimit = 150;
const consoleLimit = 200;
const bodyLimit = 64 * 1024;
const previewLimit = 8 * 1024;
export function isTextMime(value: string) {
  const mime = value.split(';', 1)[0].trim().toLowerCase();
  return mime.startsWith('text/') || /\+(?:json|xml)$/.test(mime) ||
    /^application\/(?:json|(?:x-)?ndjson|jsonl|xml|javascript|x-www-form-urlencoded)$/.test(mime);
}

type Request = { url: string; method: string; headers: Record<string, string>; postData?: string };
type Response = { status: number; headers: Record<string, string>; mimeType: string };
type Entry = { row: NetworkRow; detail: NetworkDetail; responseType?: string; started: number };
type ConsoleArgument = {
  value?: unknown;
  description?: string;
  unserializableValue?: string;
  preview?: { properties: { name: string; value?: string }[] };
};

function excerpt(value: string, limit: number) {
  return value.length > limit ? value.slice(0, limit) + '…' : value;
}

function maskedText(value: string, limit: number) {
  // Mask complete structured values before shortening their display.
  if (value.length > bodyLimit) return '[Too large to display]';
  return excerpt(String(maskCredentials(value)), limit);
}

function bodyPreview(value: string | undefined, type?: string) {
  if (value === undefined || value.length > bodyLimit) return;
  const masked = maskBody(value, type);
  if (masked !== undefined) return excerpt(masked, previewLimit);
}

function maskedHeaders(headers: Record<string, string>) {
  let remaining = previewLimit;
  const preview: [string, string][] = [];
  for (const [name, value] of Object.entries(headers)) {
    if (remaining <= 256 || preview.length === 64) break;
    if (name.length > 256 || String(value).length > bodyLimit) continue;
    const masked = (maskCredentials({ [name]: String(value) }) as Record<string, string>)[name];
    const safe = excerpt(masked, Math.min(1024, remaining - name.length));
    preview.push([name, safe]);
    remaining -= name.length + safe.length;
  }
  return Object.fromEntries(preview);
}

class TabCapture {
  readonly tab: SpaceTab;
  readonly subscribers = new Set<() => void>();
  private readonly debuggerSessions: DebuggerSessions;
  private readonly watch = new AbortController();
  private readonly network = new Map<number, Entry>();
  private readonly requests = new Map<string, number>();
  private readonly console: ConsoleRow[] = [];
  private nextId = 0;
  private startedAt = Date.now();
  private generation = 0;
  private pendingBodies = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private attaching = false;
  private attached = false;
  private failedLocation?: string;

  constructor(tab: SpaceTab, debuggerSessions: DebuggerSessions) {
    this.tab = tab;
    this.debuggerSessions = debuggerSessions;
    tab.lifetime.signal.addEventListener('abort', () => this.close(), { once: true, signal: this.watch.signal });
  }

  private start() {
    const location = this.location();
    const { url } = this.tab.info;
    const pendingUrl = pendingTabUrl(this.tab.info);
    if (this.watch.signal.aborted || this.attaching || this.attached || (!url && !pendingUrl) ||
        location === this.failedLocation || this.tab.local || this.tab.blockedLocal ||
        isLocalUrl(url) || isLocalUrl(pendingUrl)) return;
    this.attaching = true;
    const signal = this.watch.signal;
    // Runtime can replay console history when enabled. Only keep events from this attachment.
    this.startedAt = Date.now();
    void this.debuggerSessions.observePanel(this.tab, this.event, signal).then((detached) => {
      this.attached = true;
      detached.addEventListener('abort', () => {
        this.attached = false;
        this.requests.clear();
        this.generation++;
        this.start();
      }, { once: true, signal });
    }, (error: unknown) => {
      if (error instanceof ProtocolFailure && (error.code === 'USER_IN_CONTROL' ||
          error.code === 'STOPPED' || error.code === 'NOT_OWNER' || error.code === 'EXTENSION_NOT_CONNECTED')) {
        // A formerly Agent-owned debugger is resetting its input and emulation state.
        setTimeout(() => this.start(), 0);
      } else {
        this.failedLocation = location;
      }
    }).finally(() => {
      this.attaching = false;
      if (!this.attached && location !== this.location()) this.start();
    });
  }

  private location() {
    return JSON.stringify([this.tab.info.url, pendingTabUrl(this.tab.info)]);
  }

  snapshot(id?: number): PanelTraffic {
    this.start();
    if (this.watch.signal.aborted || this.tab.local || isLocalUrl(pendingTabUrl(this.tab.info))) return { network: [], console: [] };
    return {
      network: [...this.network.values()].map(({ row }) => row),
      console: this.console,
      detail: id === undefined ? undefined : this.network.get(id)?.detail,
    };
  }

  reset() {
    this.generation++;
    this.startedAt = Date.now();
    this.requests.clear();
    this.network.clear();
    this.console.length = 0;
    this.changed();
  }

  close() {
    this.watch.abort();
    clearTimeout(this.timer);
  }

  private changed() {
    if (this.timer || this.watch.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      for (const changed of this.subscribers) changed();
    }, 100);
  }

  private event = (source: chrome.debugger.DebuggerSession, method: string, params: JsonObject) => {
    if (this.watch.signal.aborted) return;
    switch (method) {
      case 'Network.requestWillBeSent':
      case 'Network.responseReceived':
      case 'Network.loadingFinished':
      case 'Network.loadingFailed':
        this.networkEvent(source, method, params);
        break;
      case 'Runtime.consoleAPICalled': {
        const time = Number(params.timestamp);
        if (time < this.startedAt) break;
        const texts: string[] = [];
        let remaining = previewLimit;
        for (const arg of params.args as ConsoleArgument[]) {
          if (remaining <= 0) break;
          const value = arg.value !== undefined ? arg.value
            : arg.preview?.properties.length ? Object.fromEntries(arg.preview.properties.map(({ name, value }) => [name, value]))
              : arg.description ?? arg.unserializableValue ?? '';
          const safe = maskedText(typeof value === 'string' ? value : JSON.stringify(value), remaining);
          texts.push(safe);
          remaining -= safe.length + 1;
        }
        this.log(time, String(params.type), 'message', texts.join(' '));
        break;
      }
      case 'Runtime.exceptionThrown': {
        const details = params.exceptionDetails as { exception?: { description?: string }; text?: string };
        const message = details.exception?.description ?? details.text ?? 'Exception';
        this.log(Number(params.timestamp), 'error', 'exception', maskedText(message, previewLimit));
        break;
      }
      case 'Log.entryAdded': {
        const entry = params.entry as { timestamp: number; level: string; text: string };
        this.log(entry.timestamp, entry.level, 'browser', maskedText(entry.text, previewLimit));
        break;
      }
    }
  };

  private log(time: number, level: string, kind: ConsoleRow['kind'], message: string) {
    if (!Number.isFinite(time) || time < this.startedAt) return;
    this.console.push({ time, level, kind, text: excerpt(message, previewLimit) });
    if (this.console.length > consoleLimit) this.console.shift();
    this.changed();
  }

  private networkEvent(source: chrome.debugger.DebuggerSession, method: string, params: JsonObject) {
    const requestId = String(params.requestId);
    const key = (source.sessionId ?? '') + ':' + requestId;
    const previous = this.network.get(this.requests.get(key) ?? -1);
    if (method === 'Network.requestWillBeSent') {
      const request = params.request as Request;
      this.requests.delete(key);
      if (params.redirectResponse && previous) this.response(previous, params.redirectResponse as Response);
      if (isLocalUrl(request.url)) return;
      const id = ++this.nextId;
      const row: NetworkRow = {
        id, url: request.url.length > bodyLimit ? '[URL too large to display]' : excerpt(maskUrl(request.url), 4096),
        method: excerpt(request.method, 64), resourceType: String(params.type ?? 'Other'),
      };
      const detail: NetworkDetail = {
        id, requestHeaders: maskedHeaders(request.headers),
        payload: bodyPreview(request.postData, contentType(request.headers)),
      };
      this.network.set(id, { row, detail, started: performance.now() });
      this.requests.set(key, id);
      if (this.network.size > networkLimit) {
        const oldest = this.network.keys().next().value!;
        this.network.delete(oldest);
        for (const [requestKey, rowId] of this.requests) if (rowId === oldest) this.requests.delete(requestKey);
      }
    } else if (previous) {
      if (method === 'Network.responseReceived') {
        previous.row.resourceType = String(params.type ?? previous.row.resourceType);
        this.response(previous, params.response as Response);
      } else {
        this.requests.delete(key);
        previous.row.ms = Math.round(performance.now() - previous.started);
        if (method === 'Network.loadingFailed') {
          previous.row.failure = maskedText(String(params.errorText ?? 'Failed'), 256);
        } else if (previous.responseType && isTextMime(previous.responseType) && Number(params.encodedDataLength) <= bodyLimit) {
          this.readBody(source, requestId, previous.detail, previous.responseType);
        }
      }
    } else return;
    this.changed();
  }

  private response(entry: Entry, response: Response) {
    entry.row.status = response.status;
    entry.row.ms = Math.round(performance.now() - entry.started);
    entry.responseType = contentType(response.headers) ?? response.mimeType;
    entry.detail.responseHeaders = maskedHeaders(response.headers);
  }

  private readBody(source: chrome.debugger.DebuggerSession, requestId: string, detail: NetworkDetail, type: string) {
    if (this.pendingBodies >= 16) return;
    const generation = this.generation;
    this.pendingBodies++;
    void debuggerApi().sendCommand(source, 'Network.getResponseBody', { requestId }).then((value) => {
      if (generation !== this.generation || this.watch.signal.aborted || this.tab.local ||
          !this.network.has(detail.id)) return;
      const { body, base64Encoded } = value as { body: string; base64Encoded: boolean };
      if (body.length > bodyLimit) return;
      const bytes = base64Encoded ? atob(body) : '';
      const text = base64Encoded ? decodeText(bytes)?.text ?? bytes : body;
      detail.body = bodyPreview(text, type);
      this.changed();
    }).catch(() => undefined).finally(() => { this.pendingBodies--; });
  }
}

export class PanelCapture {
  private readonly captures = new Map<number, TabCapture>();
  private readonly debuggerSessions: DebuggerSessions;

  constructor(debuggerSessions: DebuggerSessions) {
    this.debuggerSessions = debuggerSessions;
  }

  watch(tab: SpaceTab, changed: () => void) {
    let capture = this.captures.get(tab.tabId);
    if (capture?.tab !== tab) {
      capture?.close();
      capture = new TabCapture(tab, this.debuggerSessions);
      this.captures.set(tab.tabId, capture);
    }
    const current = capture;
    current.subscribers.add(changed);
    return {
      snapshot: (id?: number) => current.snapshot(id),
      close: () => {
        current.subscribers.delete(changed);
        if (current.subscribers.size) return;
        current.close();
        if (this.captures.get(tab.tabId) === current) this.captures.delete(tab.tabId);
      },
    };
  }

  clear() {
    for (const capture of this.captures.values()) capture.reset();
  }
}
