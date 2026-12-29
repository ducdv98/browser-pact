/** What `browser_emulate` and `browser_intercept` set on a tab. */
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

export interface InterceptRule {
  id: string;
  urlPattern: string;
  block?: boolean;
  status?: number;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
}
