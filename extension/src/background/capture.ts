import type { JsonObject, OperationArgs } from '../../../shared/protocol.ts';
import type { DebuggerSessions } from './debugger-sessions.ts';
import { failure } from './failure.ts';
import type { OverlayChannel } from './overlay-channel.ts';
import type { SpaceTab } from './spaces.ts';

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

/** Screenshots and Space previews. Taken here so the overlay can be hidden for one frame. */
export class Capture {
  private readonly sessions: DebuggerSessions;
  private readonly channel: OverlayChannel;

  constructor(sessions: DebuggerSessions, channel: OverlayChannel) {
    this.sessions = sessions;
    this.channel = channel;
  }

  private async hideOverlay(tabId: number, hidden: boolean) {
    await Promise.all(this.channel.frameIds(tabId).map((frameId) =>
      this.channel.request(tabId, frameId, { type: 'gate-hide', hidden }, 1_000).catch(() => undefined)));
  }

  async capture(tab: SpaceTab, args: CaptureArgs, signal: AbortSignal) {
    const { tabId } = tab;
    const command = (method: string, params: JsonObject = {}) => this.sessions.gate(tab, method, params, signal) as Promise<any>;
    const preview = args.preview === true;
    const hide = !preview && args.includeOverlay !== true;
    if (hide) await this.hideOverlay(tabId, true);
    try {
      const metrics = await command('Page.getLayoutMetrics');
      const visual = metrics.cssVisualViewport ?? metrics.visualViewport;
      const page = (await command('Runtime.evaluate', {
        expression: '[window.devicePixelRatio, innerWidth, innerHeight, Math.max(document.body?.scrollWidth ?? 0, innerWidth), Math.max(document.body?.scrollHeight ?? 0, innerHeight)]', returnByValue: true,
      })).result?.value as number[] | undefined;
      const dpr = Number(page?.[0] ?? 1) || 1;
      const zoom = Number(visual.scale ?? 1) || 1;
      const viewport = { width: Math.round(page?.[1] ?? visual.clientWidth), height: Math.round(page?.[2] ?? visual.clientHeight) };
      const format = preview ? 'jpeg' : args.format ?? 'png';
      const params: JsonObject = { format, fromSurface: true };
      if ((format === 'jpeg' || format === 'webp') && (args.quality !== undefined || preview)) params.quality = preview ? 55 : args.quality!;
      let outputScale = args.hiDpi && !preview ? dpr : 1;
      if (zoom !== 1 && !args.clip && !args.fullPage && !preview) {
        // A pinch-zoomed viewport is captured as it is; the page scale is reported so the zoom is not silently reset.
        outputScale = zoom;
      }
      let clip = args.clip;
      if (args.fullPage) {
        const size = metrics.cssContentSize ?? metrics.contentSize;
        clip = { x: 0, y: 0, width: page?.[3] ?? size.width, height: page?.[4] ?? size.height };
        params.captureBeyondViewport = true;
      } else if (!clip) {
        clip = { x: visual.pageX ?? 0, y: visual.pageY ?? 0, width: viewport.width / zoom, height: viewport.height / zoom };
      } else {
        clip = { x: clip.x + (visual.pageX ?? 0), y: clip.y + (visual.pageY ?? 0), width: clip.width, height: clip.height };
      }
      // `scale` multiplies the device-pixel size, so dividing by the ratio gives CSS pixels.
      const scale = preview ? Math.min(1, PREVIEW_WIDTH / clip.width) / dpr : outputScale / dpr;
      if (zoom !== 1 && !args.clip && !args.fullPage && !preview) {
        delete params.clip;
      } else {
        params.clip = { ...clip, scale };
      }
      const shot = await command('Page.captureScreenshot', params);
      if (typeof shot.data !== 'string') throw failure('CDP_ERROR', 'Chrome returned no image.');
      return {
        data: shot.data, mimeType: `image/${format}`, scale: preview ? undefined : outputScale, viewport,
        fullPage: args.fullPage === true, ...(args.clip ? { clip: { width: args.clip.width, height: args.clip.height } } : {}),
      };
    } finally {
      if (hide) await this.hideOverlay(tabId, false);
    }
  }
}
