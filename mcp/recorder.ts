import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ProtocolFailure } from '../shared/protocol-error.ts';

const MAX_BYTES = 400 * 1024 * 1024;
const RETENTION_MS = 7 * 86_400_000;
const RECORDING_ID = /^\d{8}-\d{6}-[a-z0-9]{4}$/i;
export const FRAME_INTERVAL = 100;
export const MAX_WIDTH = 1920;
export const MAX_HEIGHT = 1200;

export type Point = { x: number; y: number };
export type RecordingAction = { op: string; point?: Point; label?: string };
export type RecordingStep = {
  title: string;
  requests: { method: string; url: string; status?: number | string; purpose?: string }[];
};
type Timed<T> = T & { ms: number };
export interface Timeline {
  live: boolean;
  durationMs: number;
  frames: Timed<{ file: string; width: number; height: number; scale?: number }>[];
  actions: Timed<RecordingAction>[];
  steps: Timed<RecordingStep>[];
}
export type ScreencastFrame = { jpeg: Buffer; width: number; height: number; at: number; scale?: number };
interface RecorderOptions {
  directory: string;
  now?: () => number;
  schedule?: (ms: number, fire: () => Promise<void>) => () => void;
  frameSource?: {
    start(settings: { quality: number; maxWidth: number; maxHeight: number },
      receive: (frame: ScreencastFrame) => Promise<void>): Promise<() => Promise<void>>;
  };
  writeFrame?: (file: string, jpeg: Buffer) => Promise<number>;
  beforeFinalise?: () => void;
}
interface Bundle { recording: string; directory: string; timeline: Timeline }
interface Capture extends Bundle {
  startedAt: number;
  bytes: number;
  closed: boolean;
  lastFrame?: Buffer;
  write?: Promise<void>;
  stop?: () => Promise<void>;
  cancelTimer?: () => void;
  saving?: Promise<Bundle>;
  reportSteps?: Map<string, Timed<RecordingStep>>;
}

const badRequest = (message: string) => new ProtocolFailure({ code: 'BAD_REQUEST', message });
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
export const recordingTime = () => Math.round(performance.timeOrigin + performance.now());

async function privateDirectory(path: string) {
  const info = await lstat(path);
  if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) {
    throw badRequest('The recording folder must be a directory owned by the server user.');
  }
  if ((info.mode & 0o077) !== 0) await chmod(path, 0o700);
}

async function regularFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || (process.getuid && info.uid !== process.getuid())) {
    throw badRequest('The recording bundle contains an invalid file.');
  }
  return info;
}

async function persist(path: string, data: string | Buffer) {
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, data, { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function schedule(ms: number, fire: () => Promise<void>) {
  const timer = setTimeout(() => { void fire().catch(console.warn); }, ms).unref();
  return () => clearTimeout(timer);
}

export class Recorder {
  private readonly options: RecorderOptions;
  private readonly now: () => number;
  private capture?: Capture;
  private starting = false;

  constructor(options: RecorderOptions) {
    this.options = options;
    this.now = options.now ?? recordingTime;
  }

  async start({ live = true, maxMinutes = 5, signal }: { live?: boolean; maxMinutes?: number; signal?: AbortSignal } = {}) {
    if (!Number.isFinite(maxMinutes) || maxMinutes < 0.1 || maxMinutes > 15) {
      throw badRequest('maxMinutes must be between 0.1 and 15.');
    }
    const { frameSource } = this.options;
    if (!frameSource) throw new Error('No frame source is configured for this recording.');
    if (this.starting || (this.capture && !this.capture.closed)) throw badRequest('This tab is already recording.');
    this.starting = true;
    let capture: Capture | undefined;
    try {
      await this.capture?.saving;
      const root = this.options.directory;
      await mkdir(root, { recursive: true, mode: 0o700 });
      await privateDirectory(root);
      signal?.throwIfAborted();
      const startedAt = this.now();
      const stamp = new Date(startedAt).toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-');
      let recording: string;
      let directory: string;
      for (;;) {
        recording = `${stamp}-${randomBytes(2).toString('hex')}`;
        directory = join(root, recording);
        try {
          await mkdir(directory, { mode: 0o700 });
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
      const current: Capture = {
        recording, directory, startedAt, bytes: 0, closed: false,
        timeline: { live, frames: [], actions: [], steps: [], durationMs: 0 },
      };
      capture = current;
      await mkdir(join(directory, 'frames'), { mode: 0o700 });
      signal?.throwIfAborted();
      let capturing = false;
      const beginCapture = (at: number) => {
        if (capturing) return;
        current.startedAt = at;
        capturing = true;
      };
      current.stop = await frameSource.start({
        quality: live ? 60 : 70, maxWidth: MAX_WIDTH, maxHeight: MAX_HEIGHT,
      }, (frame) => {
        beginCapture(frame.at);
        return this.receive(current, frame);
      });
      // The source is ready once the first frame arrived, but a frame counts only when its file is written.
      await current.write?.catch(() => undefined);
      signal?.throwIfAborted();
      beginCapture(this.now());
      this.capture = current;
      current.cancelTimer = (this.options.schedule ?? schedule)(Math.max(0, maxMinutes * 60_000 - (this.now() - current.startedAt)),
        async () => { await this.save(current); });
      if (current.bytes >= MAX_BYTES) await this.save(current);
      return this.status();
    } catch (error) {
      if (capture) {
        capture.closed = true;
        await capture.stop?.().catch(() => undefined);
        await capture.write?.catch(() => undefined);
        await rm(capture.directory, { recursive: true, force: true });
      }
      throw error;
    } finally {
      this.starting = false;
    }
  }

  status() {
    const capture = this.capture;
    return {
      active: !!capture && !capture.closed,
      recording: capture?.recording,
      frames: capture?.timeline.frames.length ?? 0,
      bytes: capture?.bytes ?? 0,
    };
  }

  addAction(action: RecordingAction) {
    const capture = this.capture;
    if (capture && !capture.closed) capture.timeline.actions.push({ ...action, ms: this.now() - capture.startedAt });
  }

  addStep(step: RecordingStep, at = this.now()) {
    const capture = this.capture;
    if (capture && !capture.closed) capture.timeline.steps.push({ ...step, ms: Math.max(0, at - capture.startedAt) });
  }

  syncReportSteps(steps: (RecordingStep & { at: number; key: string })[]) {
    const capture = this.capture;
    if (!capture || capture.closed) return;
    const track = capture.reportSteps ??= new Map();
    const current = steps.findLastIndex(({ at }) => at <= capture.startedAt);
    for (const { key, at, ...step } of steps.slice(Math.max(0, current))) {
      track.set(key, { ...step, ms: Math.max(0, Math.round(at - capture.startedAt)) });
    }
  }

  private async receive(capture: Capture, frame: ScreencastFrame) {
    if (capture.closed || capture.write || frame.width > MAX_WIDTH || frame.height > MAX_HEIGHT
      || frame.width <= 0 || frame.height <= 0) return;
    const ms = Math.max(0, Math.round(frame.at - capture.startedAt));
    const previous = capture.timeline.frames.at(-1);
    if ((previous && ms - previous.ms < FRAME_INTERVAL) || capture.lastFrame?.equals(frame.jpeg)) return;
    if (capture.bytes + frame.jpeg.length > MAX_BYTES) {
      if (this.capture === capture) await this.save(capture);
      return;
    }
    const file = `frames/${capture.timeline.frames.length + 1}.jpg`;
    const path = join(capture.directory, file);
    const writeFrame = this.options.writeFrame ?? (async (destination, jpeg) => {
      await writeFile(destination, jpeg, { mode: 0o600, flag: 'wx' });
      return jpeg.length;
    });
    capture.write = (async () => {
      const bytes = await writeFrame(path, frame.jpeg);
      if (capture.bytes + bytes > MAX_BYTES) {
        await unlink(path);
        return;
      }
      capture.bytes += bytes;
      const { width, height, scale } = frame;
      capture.timeline.frames.push({ file, ms, width, height, ...(scale === undefined ? {} : { scale }) });
      capture.lastFrame = frame.jpeg;
    })();
    let failed = false;
    try {
      await capture.write;
    } catch (error) {
      failed = true;
      await rm(path, { force: true }).catch(() => undefined);
      throw error;
    } finally {
      capture.write = undefined;
      if (this.capture === capture && (failed || capture.bytes >= MAX_BYTES)) await this.save(capture);
    }
  }

  async finalise(): Promise<Bundle> {
    if (!this.capture) throw badRequest('There is no recording for this tab.');
    return this.save(this.capture);
  }

  private save(capture: Capture): Promise<Bundle> {
    if (capture.saving) return capture.saving;
    if (!capture.closed) this.options.beforeFinalise?.();
    capture.closed = true;
    capture.cancelTimer?.();
    const { recording, directory, timeline } = capture;
    timeline.durationMs = Math.max(timeline.durationMs, this.now() - capture.startedAt);
    if (capture.reportSteps) {
      timeline.steps.push(...capture.reportSteps.values());
      timeline.steps.sort((a, b) => a.ms - b.ms);
      capture.reportSteps = undefined;
    }
    capture.saving = (async () => {
      const stop = capture.stop;
      capture.stop = undefined;
      await Promise.all([capture.write?.catch(() => undefined), stop?.()]);
      capture.lastFrame = undefined;
      await persist(join(directory, 'timeline.json'), JSON.stringify(timeline));
      return { recording, directory, timeline };
    })().catch((error) => { capture.saving = undefined; throw error; });
    return capture.saving;
  }

  async cleanup() {
    const root = this.options.directory;
    if (!await lstat(root).catch((error: unknown) => { if (!missing(error)) throw error; })) return;
    await privateDirectory(root);
    const cutoff = this.now() - RETENTION_MS;
    for (const item of await readdir(root, { withFileTypes: true })) {
      if (!item.isDirectory() || !RECORDING_ID.test(item.name)) continue;
      const directory = join(root, item.name);
      const info = await lstat(join(directory, 'timeline.json')).catch((error: unknown) => {
        if (!missing(error)) throw error;
        return lstat(directory).catch((failure: unknown) => { if (!missing(failure)) throw failure; });
      });
      if (info && info.mtimeMs < cutoff) await rm(directory, { recursive: true, force: true });
    }
  }

  async load(recording: string): Promise<Bundle> {
    if (!RECORDING_ID.test(recording)) throw badRequest('Pass a valid recording id.');
    const directory = join(this.options.directory, recording);
    try {
      await privateDirectory(this.options.directory);
      await privateDirectory(directory);
      await privateDirectory(join(directory, 'frames'));
      const path = join(directory, 'timeline.json');
      await regularFile(path);
      const timeline = JSON.parse(await readFile(path, 'utf8')) as Timeline;
      if (!Array.isArray(timeline.frames) || timeline.frames.some(({ file }) => !/^frames\/\d+\.jpg$/.test(file))) {
        throw badRequest('The recording timeline is invalid.');
      }
      return { recording, directory, timeline };
    } catch (error) {
      if (missing(error)) throw badRequest('Recording not found or still active.');
      throw error;
    }
  }

  async exportHtml(recording: string, options: { skipIdle?: boolean; maxIdleMs?: number } = {}, render = false) {
    const { directory, timeline } = await this.load(recording);
    if (render && !timeline.frames.length) throw badRequest('The recording contains no frames to encode.');
    const files = [];
    let bytes = 0;
    for (const frame of timeline.frames) {
      const file = join(directory, frame.file);
      bytes += (await regularFile(file)).size;
      files.push(file);
    }
    const sources: string[] = [];
    if (!render && bytes <= 60 * 1024 * 1024) {
      for (const file of files) sources.push(`data:image/jpeg;base64,${await readFile(file, 'base64')}`);
    }
    const template = await readFile(new URL('./recording-player.html', import.meta.url), 'utf8');
    const data = JSON.stringify({ ...timeline, sources, skipIdle: true, maxIdleMs: 1000, ...options })
      .replaceAll('<', '\\u003c');
    const path = join(directory, render ? `.player-${randomBytes(8).toString('hex')}.html` : 'recording.html');
    await persist(path, template.replace('/* RECORDING_DATA */ null', () => data));
    return { path };
  }

  async exportVideo(options: {
    recording: string; format: 'mp4' | 'gif'; ffmpeg?: string; render: () => AsyncIterable<Buffer>;
  }) {
    const { directory } = await this.load(options.recording);
    const { format, ffmpeg = 'ffmpeg', render } = options;
    const path = join(directory, `recording.${format}`);
    const temporary = join(directory, `.video-${randomBytes(8).toString('hex')}.${format}`);
    await writeFile(temporary, '', { mode: 0o600, flag: 'wx' });
    const codec = format === 'mp4'
      ? ['-c:v', 'libx264', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
      : [];
    const child = spawn(ffmpeg, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate',
      String(1000 / FRAME_INTERVAL), '-filter_threads', '1', '-i', 'pipe:0', ...codec, '-threads', '1', temporary,
    ], { stdio: ['pipe', 'ignore', 'pipe'] });
    const spawned = Promise.withResolvers<void>();
    let spawnError: Error | undefined;
    child.once('spawn', () => spawned.resolve());
    child.on('error', (error) => { spawnError = error; spawned.reject(error); });
    child.stdin.on('error', () => undefined);
    let details = '';
    child.stderr.setEncoding('utf8').on('data', (data: string) => { details = (details + data).slice(-4000); });
    const exited = new Promise<number | null>((resolve) => child.once('close', resolve));
    try {
      await spawned.promise;
      await pipeline(Readable.from(render()), child.stdin);
      if (await exited !== 0) throw new Error(details.trim() || 'ffmpeg failed to encode the recording.');
      await chmod(temporary, 0o600);
      await rename(temporary, path);
      return { path };
    } catch (error) {
      if (missing(spawnError)) throw new ProtocolFailure({ code: 'FFMPEG_MISSING', message: 'ffmpeg is not on PATH.' });
      throw error;
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
      await rm(temporary, { force: true });
    }
  }
}
