// Keep the original entry point for callers of the Chrome internals.
export { ChromeDriver as Engine, CONSOLE_LIMIT, CONTEXT_GONE, EVENT_LIMIT, NAVIGATION_START_MS, NETWORK_LIMIT, parseTarget, fromTargetError } from './chrome/driver.ts';
export { fail } from './browser-driver.ts';
export type { FrameInfo, ParsedTarget, RawEvent, TabState } from './chrome/driver.ts';
export type { ConsoleEntry, NavigationCount, NetRecord, Resolved } from './browser-driver.ts';
