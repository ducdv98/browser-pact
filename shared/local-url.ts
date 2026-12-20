export const LOCAL_URL_MESSAGE = 'Local pages are unavailable to agents. Serve a local folder over http instead.';

export function isLocalUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const url = value.replace(/[\t\r\n]/g, '').replace(/^[\u0000-\u0020]+/, '');
  return /^(?:(?:view-source|filesystem|blob):[\u0000-\u0020]*)*(?:file|externalfile):/i.test(url);
}
