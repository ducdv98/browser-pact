import { captureTab } from '#extension-platform';
import { PREVIEW_QUALITY, PREVIEW_WIDTH } from './capture-args.ts';
import type { CaptureArgs } from './capture-args.ts';
import { failure } from './failure.ts';
import { interruptible } from './space-queue.ts';

/** The most the Broker takes from the extension in one message, with room to spare. */
const MAX_DATA = 48 * 1024 * 1024;

/**
 * The view and the page of a tab, in CSS pixels. A blank page, and the extension's own page that a tab is prepared with,
 * run no script of the extension: there only the view's size is known, and there is nothing to scroll.
 */
async function measure(tabId: number) {
  const [found] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      x: scrollX, y: scrollY, width: innerWidth, height: innerHeight, ratio: devicePixelRatio,
      pageWidth: document.documentElement?.scrollWidth ?? innerWidth,
      pageHeight: document.documentElement?.scrollHeight ?? innerHeight,
    }),
  }).catch(() => []);
  if (found?.result) return found.result;
  const { url = '', width = 0, height = 0 } = await chrome.tabs.get(tabId);
  if (url !== 'about:blank' && !url.startsWith(chrome.runtime.getURL('firefox-tab.html') + '#')) {
    throw failure('INTERNAL', 'Firefox could not measure the page, so it was not captured. Retry.');
  }
  return { x: 0, y: 0, width, height, ratio: 1, pageWidth: width, pageHeight: height };
}

/** Firefox captures no WebP, so it is encoded from a PNG. */
async function toWebp(url: string, quality: number | undefined) {
  const bitmap = await createImageBitmap(await (await fetch(url)).blob());
  try {
    // Firefox runs the background as a page, which has a document.
    const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
    const context = canvas.getContext('2d');
    if (!context) throw failure('INTERNAL', 'Could not encode the image.');
    context.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', quality === undefined ? undefined : quality / 100));
    if (!blob) throw failure('INTERNAL', 'Could not encode the image.');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let at = 0; at < bytes.length; at += 32_768) binary += String.fromCharCode(...bytes.subarray(at, at + 32_768));
    return btoa(binary);
  } finally {
    bitmap.close();
  }
}

/** Runs `capture` until no Pause came from the checks before it to its end. `resumed` waits while the Agent is paused. */
export async function captureBetweenPauses<T>(executor: { readonly pauses: number }, resumed: () => Promise<unknown>,
  check: () => Promise<void>, capture: () => Promise<T>) {
  for (;;) {
    const before = executor.pauses;
    await resumed();
    await check();
    const shot = await capture();
    await resumed();
    if (executor.pauses !== before) continue;
    // The page can have gone elsewhere while it was captured.
    await check();
    return shot;
  }
}

/** A screenshot or a preview of one Firefox tab. `hideOverlay` is called just before the page is captured. */
export async function firefoxShot(tabId: number, args: CaptureArgs, hideOverlay: () => Promise<void>, signal: AbortSignal) {
  const preview = args.preview === true;
  const page = await interruptible(measure(tabId), signal);
  const viewport = { width: page.width, height: page.height };
  const contentSize = { width: page.pageWidth, height: page.pageHeight };
  const format = preview ? 'jpeg' : args.format ?? 'png';
  const fullPage = !preview && args.fullPage === true;
  const target = preview || fullPage ? undefined : args.clip;
  const scale = preview ? Math.min(1, PREVIEW_WIDTH / (page.width || PREVIEW_WIDTH)) : args.hiDpi ? page.ratio : 1;
  const rect = fullPage ? { x: 0, y: 0, ...contentSize }
    : target ? { ...target, x: target.x + page.x, y: target.y + page.y } : undefined;
  const quality = preview ? Math.round(PREVIEW_QUALITY * 100) : format === 'png' ? undefined : args.quality;
  await hideOverlay();
  signal.throwIfAborted();
  const url = await interruptible(captureTab(tabId, {
    format: format === 'jpeg' ? 'jpeg' : 'png', scale, ...(rect ? { rect } : {}),
    ...(format === 'jpeg' && quality !== undefined ? { quality } : {}),
  }).catch((error: unknown) => {
    throw failure('INTERNAL', `Firefox could not capture the tab: ${error instanceof Error ? error.message : String(error)}`);
  }), signal);
  const data = format === 'webp' ? await interruptible(toWebp(url, quality), signal) : url.slice(url.indexOf(',') + 1);
  if (data.length > MAX_DATA) {
    throw failure('UNSUPPORTED', 'The image is too large. Capture a target or the view, or use format jpeg.');
  }
  return {
    data, mimeType: `image/${format}`, scale: preview ? undefined : scale, viewport, contentSize, fullPage,
    ...(target ? { clip: { width: target.width, height: target.height } } : {}),
  };
}
