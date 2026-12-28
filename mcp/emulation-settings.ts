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
