import type { JsonObject, OperationArgs } from '../../../shared/protocol.ts';
import type { DebuggerSessions, PreviewCommand } from './debugger-sessions.ts';
import { failure } from './failure.ts';
import type { OverlayChannel } from './overlay-channel.ts';
import { interruptible } from './space-queue.ts';
import type { SpaceTab } from './spaces.ts';

interface Size { width: number; height: number }
interface PageOffset { pageX: number; pageY: number }
interface VisualViewport extends PageOffset { clientWidth: number; clientHeight: number; scale: number }
interface LayoutMetrics {
  cssVisualViewport?: VisualViewport;
  visualViewport: VisualViewport;
  cssLayoutViewport?: PageOffset;
  layoutViewport: PageOffset;
  cssContentSize?: Size;
  contentSize: Size;
}

type CaptureArgs = OperationArgs['screenshot'] & {
  format?: 'png' | 'jpeg' | 'webp';
  quality?: number;
  fullPage?: boolean;
  clip?: { x: number; y: number; width: number; height: number };
  hiDpi?: boolean;
  includeOverlay?: boolean;
  preview?: boolean;
};

const PREVIEW_WIDTH = 320;
const PREVIEW_QUALITY = 0.55;

async function encodePreview(data: string, viewportWidth: number) {
  const source = await fetch(`data:image/png;base64,${data}`);
  const bitmap = await createImageBitmap(await source.blob());
  try {
    const width = Math.min(PREVIEW_WIDTH, viewportWidth, bitmap.width);
    const height = Math.max(1, Math.round(bitmap.height * width / bitmap.width));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) throw failure('INTERNAL', 'Could not resize the preview.');
    context.drawImage(bitmap, 0, 0, width, height);
    const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: PREVIEW_QUALITY });
    const bytes = new Uint8Array(await jpeg.arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  } finally {
    bitmap.close();
  }
}

/** Screenshots and Space previews. Taken here so the overlay can be hidden for one frame. */
export class Capture {
  private readonly sessions: DebuggerSessions;
  private readonly channel: OverlayChannel;
  private readonly inFlight = new Map<number, Promise<void>>();

  constructor(sessions: DebuggerSessions, channel: OverlayChannel) {
    this.sessions = sessions;
    this.channel = channel;
  }

  async preview(tab: SpaceTab, agentControlled: boolean) {
    const { tabId, space, info } = tab;
    if (space.closed || space.summary.userReason === 'takeover') return null;
    const url = info.url;
    if (!url || !/^(https?:\/\/|about:blank$)/i.test(url)) return null;
    // Keep the cancellation signal from the same control state as the session choice.
    const control = new AbortController();
    const signal = AbortSignal.any([tab.lifetime.signal, tab.localDocument.signal, space.commands.signal,
      control.signal, AbortSignal.timeout(2_000)]);
    space.controlChanges.addEventListener('change', () => control.abort(), { once: true, signal });
    const stillActive = async () => {
      const live = await interruptible(chrome.tabs.get(tabId), signal);
      return !signal.aborted && live.windowId === space.windowId && live.active && live.url === url && !live.pendingUrl;
    };
    try {
      if (!await stillActive() || signal.aborted) return null;
      const shot = await this.capture(tab, { tabId, preview: true }, signal, !agentControlled);
      if (signal.aborted) return null;
      if (!await stillActive() || signal.aborted) return null;
      return `data:${shot.mimeType};base64,${shot.data}`;
    } finally {
      control.abort();
    }
  }

  async capture(tab: SpaceTab, args: CaptureArgs, signal: AbortSignal, temporaryPreview = false) {
    const { tabId } = tab;
    // An interrupted queue job can finish before its overlay has been restored.
    let previous: Promise<void> | undefined;
    while ((previous = this.inFlight.get(tabId))) await interruptible(previous, signal);
    signal.throwIfAborted();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.inFlight.set(tabId, promise);
    // The image does not wait for the overlay to come back, but the next capture does.
    const overlay = { restored: Promise.resolve() };
    try {
      if (temporaryPreview) {
        return await this.sessions.withPreview(tab, signal, (command) => this.screenshot(tabId, args, signal, command, overlay));
      }
      const command: PreviewCommand = (method, params = {}) => this.sessions.gate(tab, method, params, signal);
      return await this.screenshot(tabId, args, signal, command, overlay);
    } finally {
      void overlay.restored.then(() => {
        this.inFlight.delete(tabId);
        resolve();
      });
    }
  }

  private async screenshot(tabId: number, args: CaptureArgs, signal: AbortSignal, command: PreviewCommand, overlay: { restored: Promise<void> }) {
    const preview = args.preview === true;
    let restoreOverlay = false;
    try {
      const [metrics, evaluated] = await Promise.all([
        command<LayoutMetrics>('Page.getLayoutMetrics'),
        command<{ result?: { value?: [number, number, number, number, number] } }>('Runtime.evaluate', {
          expression: `[window.devicePixelRatio, innerWidth, innerHeight,
            Math.max(document.body?.scrollWidth ?? 0, innerWidth),
            Math.max(document.body?.scrollHeight ?? 0, innerHeight)]`,
          returnByValue: true,
        }),
      ]);
      const page = evaluated.result?.value;
      const visual = metrics.cssVisualViewport ?? metrics.visualViewport;
      const layout = metrics.cssLayoutViewport ?? metrics.layoutViewport;
      const size = metrics.cssContentSize ?? metrics.contentSize;
      const contentSize = { width: size.width, height: size.height };
      const dpr = page?.[0] || 1;
      const zoom = visual.scale || 1;
      const viewport = { width: Math.round(page?.[1] ?? visual.clientWidth), height: Math.round(page?.[2] ?? visual.clientHeight) };
      const format = preview ? 'jpeg' : args.format ?? 'png';
      const params: JsonObject = { format };
      if (preview) {
        // A CDP clip resizes the compositor surface and can stall when the
        // window is occluded. Capture its viewport and scale the image here.
        params.format = 'png';
        params.optimizeForSpeed = true;
      } else if (format !== 'png' && args.quality !== undefined) params.quality = args.quality;
      const fullPage = !preview && args.fullPage === true;
      const target = preview ? undefined : args.clip;
      const viewportShot = !fullPage && !target;
      const outputScale = (args.hiDpi && !preview ? dpr : 1) * (viewportShot ? zoom : 1);
      let clip;
      if (fullPage) {
        clip = { x: 0, y: 0, width: page?.[3] ?? size.width, height: page?.[4] ?? size.height };
        params.captureBeyondViewport = true;
      } else if (target) {
        clip = { ...target, x: target.x + layout.pageX, y: target.y + layout.pageY };
        params.captureBeyondViewport = true;
      } else {
        clip = { x: visual.pageX, y: visual.pageY, width: viewport.width / zoom, height: viewport.height / zoom };
      }
      // Chrome multiplies `scale` by the ratio this session emulates, so divide it out to get the size asked for.
      if (!preview) params.clip = { ...clip, scale: outputScale / dpr };
      if (!preview && args.includeOverlay !== true && this.channel.frameIds(tabId).includes(0)) {
        restoreOverlay = true;
        await this.channel.request(tabId, 0, { type: 'capture-visibility', hidden: true }, 1_000, signal);
      }
      const shot = await command<{ data?: string }>('Page.captureScreenshot', params);
      if (typeof shot?.data !== 'string') throw failure('CDP_ERROR', 'Chrome returned no image.');
      const data = preview ? await interruptible(encodePreview(shot.data, viewport.width), signal) : shot.data;
      return {
        data, mimeType: `image/${format}`, scale: preview ? undefined : outputScale, viewport, contentSize,
        fullPage, ...(target && !fullPage ? { clip: { width: target.width, height: target.height } } : {}),
      };
    } finally {
      if (restoreOverlay) {
        overlay.restored = this.channel.request(tabId, 0, { type: 'capture-visibility', hidden: false }, 1_000).then(() => undefined, () => undefined);
      }
    }
  }
}
