import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

export type BrowserKey = 'chrome' | 'brave' | 'edge' | 'chromium';
export type Platform = 'linux' | 'darwin';
export const BROWSER_KEYS: readonly BrowserKey[] = ['chrome', 'brave', 'edge', 'chromium'];

export const browserLabel: Record<BrowserKey, string> = {
  chrome: 'Google Chrome', brave: 'Brave', edge: 'Microsoft Edge', chromium: 'Chromium',
};

const pathVariable: Record<BrowserKey, string> = {
  chrome: 'CHROME_PATH', brave: 'BRAVE_PATH', edge: 'EDGE_PATH', chromium: 'CHROMIUM_PATH',
};
export const browserPathVariable = (browser: BrowserKey) => pathVariable[browser];

const linuxNames: Record<BrowserKey, string[]> = {
  chrome: ['google-chrome-stable', 'google-chrome', 'chrome'],
  brave: ['brave-browser', 'brave', 'brave-browser-stable'],
  edge: ['microsoft-edge', 'microsoft-edge-stable'],
  chromium: ['chromium', 'chromium-browser'],
};
const macPaths: Record<BrowserKey, string> = {
  chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  brave: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  edge: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  chromium: '/Applications/Chromium.app/Contents/MacOS/Chromium',
};

const linuxHostFolder: Record<BrowserKey, string> = {
  chrome: 'google-chrome', brave: 'BraveSoftware/Brave-Browser', edge: 'microsoft-edge', chromium: 'chromium',
};
// Brave on macOS reads Chrome's folder.
const macHostFolder: Record<BrowserKey, string> = {
  chrome: 'Google/Chrome', brave: 'Google/Chrome', edge: 'Microsoft Edge', chromium: 'Chromium',
};

// One table shared by the installer, uninstall and doctor.
export function nativeHostDirectory(options: {
  browser: BrowserKey; platform: Platform; userHome: string; env: NodeJS.ProcessEnv;
}) {
  if (options.platform === 'darwin') {
    return join(options.userHome, 'Library/Application Support', macHostFolder[options.browser], 'NativeMessagingHosts');
  }
  const config = options.env.XDG_CONFIG_HOME || join(options.userHome, '.config');
  return join(config, linuxHostFolder[options.browser], 'NativeMessagingHosts');
}

const SAFE = /^[\w@%+=:,./-]+$/;
export const shellQuote = (value: string) => SAFE.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

/** Where Firefox looks for native hosts, for every profile. */
export const firefoxHostDirectory = (userHome: string) => join(userHome, '.mozilla/native-messaging-hosts');

function executable(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findBrowser(browser: BrowserKey, platform: string, env: NodeJS.ProcessEnv): string | undefined {
  const override = env[pathVariable[browser]];
  if (override) return override;
  if (platform === 'darwin') return executable(macPaths[browser]) ? macPaths[browser] : undefined;
  for (const directory of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const name of linuxNames[browser]) {
      const candidate = join(directory, name);
      if (executable(candidate)) return candidate;
    }
  }
  return undefined;
}
