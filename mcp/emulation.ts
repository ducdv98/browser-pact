import type { JsonObject } from '../shared/protocol.ts';

export interface Emulation {
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
  mobile?: boolean;
  userAgent?: string;
  touch?: boolean;
  colorScheme?: 'light' | 'dark';
  offline?: boolean;
}

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const PIXEL_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';
const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

export const PRESETS: Record<string, Emulation> = {
  'iphone 15': { width: 393, height: 852, deviceScaleFactor: 3, mobile: false, touch: true, userAgent: IPHONE_UA },
  'pixel 8': { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: false, touch: true, userAgent: PIXEL_UA },
  ipad: { width: 820, height: 1180, deviceScaleFactor: 2, mobile: false, touch: true, userAgent: IPAD_UA },
  'desktop 1440': { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false, touch: false },
};

/** Merges the request into what is already emulated; a device preset comes first, explicit options override it. */
export function mergeEmulation(previous: Emulation | undefined, request: Emulation & { device?: string }): Emulation {
  const { device, ...explicit } = request;
  let base: Emulation = { ...previous };
  if (device !== undefined) {
    const preset = PRESETS[device.trim().toLowerCase()];
    if (!preset) throw new Error(`Unknown device ${device}. Presets: iPhone 15, Pixel 8, iPad, Desktop 1440.`);
    // A device without a user agent restores the browser's own.
    base = { ...base, userAgent: undefined, ...preset };
  }
  const merged = { ...base, ...Object.fromEntries(Object.entries(explicit).filter(([, value]) => value !== undefined)) } as Emulation;
  if (explicit.touch === undefined && (explicit.width !== undefined || explicit.height !== undefined) && explicit.mobile !== undefined) {
    merged.touch = explicit.mobile;
  }
  return merged;
}

export interface EmulationCommand { method: string; params: JsonObject }

/** `refused` is a change that Chrome took only in part: a size that it set and `state` does not have is taken back. */
export function emulationCommands(state: Emulation | undefined, refused?: Emulation): EmulationCommand[] {
  if (!state) {
    return [
      { method: 'Emulation.clearDeviceMetricsOverride', params: {} },
      { method: 'Emulation.setUserAgentOverride', params: { userAgent: '' } },
      { method: 'Emulation.setTouchEmulationEnabled', params: { enabled: false } },
      { method: 'Emulation.setEmulatedMedia', params: { features: [] } },
      { method: 'Emulation.setScrollbarsHidden', params: { hidden: false } },
      { method: 'Network.emulateNetworkConditions', params: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 } },
    ];
  }
  const commands: EmulationCommand[] = [];
  if (state.width !== undefined && state.height !== undefined) {
    commands.push({
      method: 'Emulation.setDeviceMetricsOverride',
      params: { width: state.width, height: state.height, deviceScaleFactor: state.deviceScaleFactor ?? 0, mobile: state.mobile ?? false },
    });
  } else if (state.deviceScaleFactor !== undefined) {
    commands.push({ method: 'Emulation.setDeviceMetricsOverride', params: { width: 0, height: 0, deviceScaleFactor: state.deviceScaleFactor, mobile: state.mobile ?? false } });
  } else if (refused) {
    commands.push({ method: 'Emulation.clearDeviceMetricsOverride', params: {} });
  }
  // A device-sized view uses overlay scrollbars, so the page sees exactly the emulated width.
  commands.push({ method: 'Emulation.setScrollbarsHidden', params: { hidden: state.width !== undefined } });
  commands.push({ method: 'Emulation.setUserAgentOverride', params: { userAgent: state.userAgent ?? '' } });
  commands.push({ method: 'Emulation.setTouchEmulationEnabled', params: { enabled: state.touch ?? false, ...(state.touch ? { maxTouchPoints: 5 } : {}) } });
  commands.push({ method: 'Emulation.setEmulatedMedia', params: { features: state.colorScheme ? [{ name: 'prefers-color-scheme', value: state.colorScheme }] : [] } });
  commands.push({ method: 'Network.emulateNetworkConditions', params: { offline: state.offline ?? false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 } });
  return commands;
}

export interface InterceptRule {
  id: string;
  urlPattern: string;
  block?: boolean;
  status?: number;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
}

/** URL glob: `*` matches any run of characters and `?` any one character. */
export function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

export function matchRule(rules: InterceptRule[], url: string): InterceptRule | undefined {
  return rules.find((rule) => globToRegExp(rule.urlPattern).test(url));
}
