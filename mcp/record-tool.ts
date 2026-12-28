import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { z } from 'zod';
import { maskCredentials } from '../shared/credential-mask.ts';
import { resolveStateFolder } from '../shared/identity.ts';
import { ProtocolFailure } from '../shared/protocol-error.ts';
import type { AgentEvent, GiveBackNoteScope, InputStep, SpaceSummary } from '../shared/protocol.ts';
import type { BrokerClient } from './broker-client.ts';
import { Recorder, FRAME_INTERVAL, recordingTime } from './recorder.ts';
import type { RecordingStep, ScreencastFrame } from './recorder.ts';
import { renderRecording } from './recording-renderer.ts';
import { tools } from './tool-schemas.ts';

export const browserRecord = tools.find((tool) => tool.name === 'browser_record')!;
type RecordArgs = z.output<typeof browserRecord.inputSchema>;
type ReportTimeline = (tabId: number) => (RecordingStep & { key: string; at: number })[];

type Entry = {
  spaceId: number;
  owner: string;
  recorder: Recorder;
  start?: AbortController;
  startFinished?: Promise<void>;
  detached: boolean;
  awaitingReturn: boolean;
  resume?: () => Promise<void>;
  receive?: (frame: ScreencastFrame) => void;
};

/** Longest wait for the first frame. Chrome may not be drawing the page, for example while a dialog is open. */
const FIRST_FRAME_MS = 2_000;

const lost = () => new ProtocolFailure({ code: 'EXTENSION_NOT_CONNECTED', message: 'The browser connection was lost.' });
const detached = () => new ProtocolFailure({ code: 'DEBUGGER_DETACHED', message: 'Chrome detached the recording debugger.' });
const badRequest = (message: string) => new ProtocolFailure({ code: 'BAD_REQUEST', message });
const reportError = (error: unknown) => console.warn('Recording cleanup failed', error);

function jpegSize(jpeg: Buffer) {
  if (jpeg.length < 4 || jpeg.readUInt16BE(0) !== 0xffd8) return;
  for (let offset = 2; offset + 8 < jpeg.length;) {
    if (jpeg[offset++] !== 0xff) return;
    while (jpeg[offset] === 0xff) offset++;
    const marker = jpeg[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 6 >= jpeg.length) return;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: jpeg.readUInt16BE(offset + 5), height: jpeg.readUInt16BE(offset + 3) };
    }
    const length = jpeg.readUInt16BE(offset);
    if (length < 2) return;
    offset += length;
  }
}

/** Keeps the latest page change when Chrome delivers several frames within one capture interval. */
function sampleFrames(write: (frame: ScreencastFrame) => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let next: ScreencastFrame | undefined;
  let nextAt = 0;
  function flush() {
    timer = undefined;
    if (!next) return;
    const frame = next;
    next = undefined;
    const at = Math.max(recordingTime(), nextAt);
    nextAt = at + FRAME_INTERVAL;
    void write({ ...frame, at }).catch(reportError);
  }
  return {
    receive(frame: ScreencastFrame) {
      next = frame;
      if (timer) return;
      const wait = nextAt - recordingTime();
      if (wait <= 0) flush();
      else timer = setTimeout(flush, wait);
    },
    stop() {
      clearTimeout(timer);
      next = undefined;
    },
  };
}

export function createRecordingTools(broker: BrokerClient, reportTimeline?: ReportTimeline) {
  const directory = join(resolveStateFolder(homedir(), process.env), 'recordings');
  const storage = new Recorder({ directory });
  const retention = storage.cleanup().catch(reportError);
  const entries = new Map<number, Entry>();
  let connection = new AbortController();

  function syncReport(tabId: number, entry: Entry) {
    if (!reportTimeline) return;
    try {
      entry.recorder.syncReportSteps(reportTimeline(tabId));
    } catch (error) {
      console.warn('Could not read report captions', error);
    }
  }

  async function target(tabId?: number, signal?: AbortSignal) {
    const { you, spaces } = await broker.request<{ you: string; spaces: SpaceSummary[] }>('spaces.list', {}, undefined, signal);
    const owned = spaces.filter((space) => space.owner === you && space.ownerConnected);
    if (tabId !== undefined) {
      const space = spaces.find(({ tabs }) => tabs.some((tab) => tab.tabId === tabId));
      if (!space) throw new ProtocolFailure({ code: 'TAB_NOT_IN_SPACE', message: `Tab ${tabId} is not in a Space.` });
      return { tabId, spaceId: space.spaceId, owner: you };
    }
    const available = owned.flatMap(({ spaceId, tabs }) => tabs.filter((tab) => tab.active && tab.managed)
      .map((tab) => ({ tabId: tab.tabId, spaceId })));
    if (available.length !== 1) throw badRequest('Pass tabId to choose a managed tab in a Space you own.');
    return { ...available[0], owner: you };
  }

  async function start(args: RecordArgs, browser = connection.signal, retries = 1): Promise<ReturnType<Recorder['status']>> {
    await retention;
    browser.throwIfAborted();
    const { tabId, spaceId, owner } = await target(args.tabId, browser);
    browser.throwIfAborted();
    const previous = entries.get(tabId);
    if (previous?.start || previous?.recorder.status().active) throw badRequest('This tab is already recording.');
    if (previous?.recorder.status().recording) await previous.recorder.finalise();
    browser.throwIfAborted();
    if (entries.get(tabId) !== previous) throw badRequest('This tab is already starting a recording.');

    const controller = new AbortController();
    const signal = AbortSignal.any([browser, controller.signal]);
    const startFinished = Promise.withResolvers<void>();
    const startingRun = randomUUID();
    const mode = args.live === false ? 'clean' : 'live';
    const inStart = <T>(call: () => T) => broker.inRun({ id: startingRun, spaceId, signal }, call);
    let panelPublished = false;
    const recorder = new Recorder({
      directory,
      frameSource: {
        async start(settings, receive) {
          let modeRequested = false;
          let streamRequested = false;
          let resuming: Promise<void> | undefined;
          const sample = sampleFrames(receive);
          const attach = async (initial = false) => {
            streamRequested = true;
            const request = () => broker.request('cdp', {
              tabId, method: 'Page.startScreencast', params: { format: 'jpeg', ...settings },
            }, undefined, signal);
            if (initial) await inStart(request);
            else await request();
            entry.detached = false;
          };
          const stop = async () => {
            entry.receive = undefined;
            entry.resume = undefined;
            sample.stop();
            if (browser.aborted) return;
            if (signal.aborted && entry.start) await broker.cancelRun(startingRun);
            await resuming?.catch(() => undefined);
            if (streamRequested && !entry.detached && !browser.aborted) {
              await broker.request('cdp', { tabId, method: 'Page.stopScreencast', params: {}, deadlineMs: 1000 }, 2000, browser)
                .catch(() => undefined);
            }
            if (!modeRequested || browser.aborted) return;
            await broker.request('record.state', { tabId, mode: null }, 2000, browser).catch(() => undefined);
            if (panelPublished && !browser.aborted) {
              await broker.request('panel.report', { tabId, recording: null }, 2000, browser)
                .catch((error) => console.warn('Could not clear the panel recording', error));
            }
          };
          try {
            signal.throwIfAborted();
            // Waits in the Space's queue, so a paused start shows no REC mark. There is no screencast to stop yet.
            await inStart(() => broker.request('cdp', { tabId, method: 'Page.stopScreencast', params: {} }, undefined, signal));
            signal.throwIfAborted();
            modeRequested = true;
            // Answers once the page has painted without the overlay. Chrome's first frame is what the page showed
            // last, and frames arrive late and out of order, so the screencast must not start before that.
            await inStart(() => broker.request('record.state', { tabId, mode }, undefined, signal));
            signal.throwIfAborted();
            const firstFrame = Promise.withResolvers<void>();
            entry.receive = (frame) => {
              sample.receive(frame);
              firstFrame.resolve();
            };
            await attach(true);
            // A static page sends no second frame, so a recording stopped at once would be empty.
            const timer = setTimeout(firstFrame.resolve, FIRST_FRAME_MS);
            signal.addEventListener('abort', () => firstFrame.resolve(), { once: true });
            await firstFrame.promise;
            clearTimeout(timer);
            signal.throwIfAborted();
            if (entry.detached) throw detached();
            entry.resume = () => resuming ??= attach().then(() => { entry.awaitingReturn = false; })
              .finally(() => { resuming = undefined; });
            return stop;
          } catch (error) {
            await stop();
            throw error;
          }
        },
      },
      beforeFinalise: () => syncReport(tabId, entry),
    });
    const entry: Entry = {
      spaceId, owner, recorder, start: controller, startFinished: startFinished.promise, detached: false, awaitingReturn: false,
    };
    entries.set(tabId, entry);
    try {
      const status = await recorder.start({ live: args.live, maxMinutes: args.maxMinutes, signal });
      signal.throwIfAborted();
      syncReport(tabId, entry);
      if (status.active) {
        panelPublished = true;
        await broker.request('panel.report', { tabId, recording: { startedAt: recordingTime() } }, 2000, signal)
          .catch((error) => console.warn('Could not update the panel recording', error));
      }
      signal.throwIfAborted();
      return recorder.status();
    } catch (error) {
      if (entries.get(tabId) === entry) {
        if (previous) entries.set(tabId, previous);
        else entries.delete(tabId);
      }
      if (retries > 0 && !signal.aborted && error instanceof ProtocolFailure && error.code === 'DEBUGGER_DETACHED') {
        return start(args, signal, retries - 1);
      }
      throw error;
    } finally {
      entry.start = undefined;
      startFinished.resolve();
    }
  }

  async function stopRecordingFromPanel(tabId: number) {
    const entry = entries.get(tabId);
    if (!entry?.recorder.status().recording) return;
    const { recording } = await entry.recorder.finalise();
    return storage.exportHtml(recording);
  }

  function finalizeTab(entry: Entry, error: ProtocolFailure) {
    entry.start?.abort(error);
    if (entry.recorder.status().recording) void entry.recorder.finalise().catch(reportError);
  }

  broker.on('event', (event: AgentEvent) => {
    if (event.type === 'cdp' && event.method === 'Page.screencastFrame' && event.sessionId === undefined) {
      const entry = entries.get(event.tabId);
      if (!entry?.receive) return;
      const { sessionId, data, metadata } = event.params;
      if (typeof sessionId === 'number') {
        void broker.request('cdp', {
          tabId: event.tabId, method: 'Page.screencastFrameAck', params: { sessionId }, deadlineMs: 1000,
        }, 2000).catch(() => undefined);
      }
      if (typeof data !== 'string') return;
      const jpeg = Buffer.from(data, 'base64');
      const size = jpegSize(jpeg);
      if (!size) return;
      const meta = metadata as { deviceWidth?: number; pageScaleFactor?: number } | undefined;
      const deviceWidth = meta?.deviceWidth;
      const scale = deviceWidth && deviceWidth > 0 ? size.width / deviceWidth * (meta.pageScaleFactor ?? 1) : 1;
      entry.receive({ jpeg, ...size, at: recordingTime(), scale });
    } else if (event.type === 'debugger-detached' || event.type === 'tab-closed' || event.type === 'tab-removed') {
      const entry = entries.get(event.tabId);
      if (!entry) return;
      entry.detached = true;
      if (event.type === 'debugger-detached' && (entry.awaitingReturn || entry.start)) return;
      if (event.type !== 'debugger-detached') entries.delete(event.tabId);
      finalizeTab(entry, event.type === 'debugger-detached' ? detached() : new ProtocolFailure(event.type === 'tab-removed'
        ? { code: 'TAB_NOT_IN_SPACE', message: event.reason }
        : { code: 'TAB_CLOSED', message: 'The recording tab closed.' }));
    } else if (event.type === 'control') {
      const { spaceId, owner, ownerConnected, control } = event.space;
      for (const entry of entries.values()) {
        if (entry.spaceId !== spaceId || (!entry.start && !entry.recorder.status().active)) continue;
        if (owner !== entry.owner || !ownerConnected || control === 'STOPPED') {
          finalizeTab(entry, new ProtocolFailure({ code: 'NOT_OWNER', message: 'The recording Space changed owners.' }));
        } else if (control === 'USER_CONTROL') {
          entry.awaitingReturn = true;
        } else if (control === 'AGENT_CONTROL' && entry.awaitingReturn) {
          void entry.resume?.().catch((error) => {
            if (error instanceof ProtocolFailure && error.code === 'USER_IN_CONTROL') return;
            reportError(error);
            if (entry.recorder.status().active) void entry.recorder.finalise().catch(reportError);
          });
        }
      }
    } else if (event.type === 'space-closed') {
      for (const [tabId, entry] of entries) {
        if (entry.spaceId !== event.spaceId) continue;
        entries.delete(tabId);
        entry.detached = true;
        finalizeTab(entry, new ProtocolFailure({ code: 'SPACE_CLOSED', message: 'The recording Space closed.' }));
      }
    }
  });

  return {
    cancelPendingRecordingStart() {
      connection.abort(lost());
      connection = new AbortController();
    },
    async finalizeRecording() {
      const current = [...entries.values()];
      entries.clear();
      await Promise.all(current.filter((entry) => entry.recorder.status().recording)
        .map((entry) => entry.recorder.finalise().catch(reportError)));
    },
    stopRecordingFromPanel,
    isCapturing(tabId: number) { return entries.get(tabId)?.receive !== undefined; },
    syncReport(tabId: number) {
      const entry = entries.get(tabId);
      if (entry?.recorder.status().active) syncReport(tabId, entry);
    },
    recordInput(tabId: number, steps: InputStep[], label?: string) {
      const recorder = entries.get(tabId)?.recorder;
      if (!recorder?.status().active) return;
      const drag = steps.some((step) => step.drag !== undefined);
      const pointer = steps.findLast(({ params }) => typeof params.x === 'number' && typeof params.y === 'number');
      const op = drag ? 'drag' : pointer?.params.type === 'mouseReleased' ? 'click'
        : pointer?.params.type === 'mouseWheel' ? 'scroll' : pointer ? 'hover'
          : steps.some(({ method }) => method === 'Input.insertText') ? 'type' : 'press';
      const point = pointer ? { x: Number(pointer.params.x), y: Number(pointer.params.y) } : undefined;
      recorder.addAction({ op, point, ...(label ? { label: String(maskCredentials(label)) } : {}) });
    },
    async handle(args: RecordArgs, setNoteScope?: (scope: GiveBackNoteScope) => void) {
      if (args.action === 'export') {
        await retention;
        const recording = args.recording;
        if (!recording) throw badRequest('Pass a recording id to export.');
        const options = { skipIdle: args.skipIdle ?? true, maxIdleMs: args.maxIdleMs ?? 1000 };
        if (args.format === undefined || args.format === 'html') return storage.exportHtml(recording, options);
        async function* render() {
          const { path } = await storage.exportHtml(recording!, options, true);
          try {
            yield* renderRecording(path);
          } finally {
            await rm(path, { force: true });
          }
        }
        return storage.exportVideo({ recording, format: args.format, render });
      }
      if (args.action === 'start') return start(args);
      let tabId = args.tabId;
      if (tabId === undefined) {
        const active = [...entries].filter(([, entry]) => entry.start || entry.recorder.status().active);
        tabId = active.length === 1 ? active[0][0] : (await target()).tabId;
      }
      const entry = entries.get(tabId);
      if (args.action === 'status') {
        setNoteScope?.({ tabId });
        return entry?.recorder.status() ?? { active: false, frames: 0, bytes: 0 };
      }
      if (entry?.start && !entry.recorder.status().active) {
        entry.start.abort(new ProtocolFailure({ code: 'STOPPED', message: 'The pending recording was stopped.' }));
        await entry.startFinished;
        return { stopped: true };
      }
      if (!entry || !entry.recorder.status().recording) throw badRequest('There is no recording for this tab.');
      const { recording } = await entry.recorder.finalise();
      return { recording };
    },
  };
}
