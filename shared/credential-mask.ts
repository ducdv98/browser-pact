const sensitive = /passw(or)?d|passphrase|^pass$|^pwd$|secret|token|api[-_]?key|session|cookie|credential|auth|signature|private[-_]?key|form[-_]?key|csrf|xsrf|(^|[-_])otp($|[-_])/i;
const exceptions = /^(?:author|authors|authority|authored|token_type|expires_in|session_state|\w+_tokens)$/i;

function secret(name: string) {
  return name.split(/[.\[\]]+/).some((part) => sensitive.test(part) && !exceptions.test(part));
}

function redacted(value: unknown) {
  return `[redacted ${typeof value === 'string' ? Array.from(value).length : JSON.stringify(value)?.length ?? 0} chars]`;
}

function maskUrlValue(value: string) {
  // Saved URLs may pass through masking repeatedly during recovery.
  return /^\[redacted \d+ chars\]$/.test(value) ? value : redacted(value);
}

function maskParameters(params: URLSearchParams) {
  for (const name of new Set(params.keys())) {
    if (!secret(name)) continue;
    const values = params.getAll(name);
    params.delete(name);
    for (const value of values) params.append(name, maskUrlValue(value));
  }
}

export function maskUrl(value: string) {
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const url = new URL(value);
    for (const field of ['username', 'password'] as const) {
      if (!url[field]) continue;
      let decoded = url[field];
      try { decoded = decodeURIComponent(decoded); } catch { /* The URL may contain a malformed escape. */ }
      if (maskUrlValue(decoded) !== decoded) url[field] = redacted(url[field]);
    }
    if ([...url.searchParams.keys()].some(secret)) maskParameters(url.searchParams);
    if (url.hash.includes('=')) {
      const separator = url.hash.indexOf('?');
      const prefix = separator === -1 ? '' : url.hash.slice(1, separator + 1);
      const params = new URLSearchParams(url.hash.slice(separator === -1 ? 1 : separator + 1));
      if ([...params.keys()].some(secret)) {
        maskParameters(params);
        url.hash = prefix + params.toString();
      }
    }
    return url.href;
  } catch {
    return value;
  }
}

function maskHeader(name: string, value: unknown): unknown {
  if (typeof value !== 'string') return redacted(value);
  if (/^(?:proxy-)?authorization$/i.test(name)) {
    const match = /^(\S+)\s+(.+)$/.exec(value);
    return match ? `${match[1]} ${redacted(match[2])}` : redacted(value);
  }
  if (name.toLowerCase() === 'cookie' || name.toLowerCase() === 'set-cookie') {
    return value.split('\n').map((line) => line.split(';').map((part, index) =>
      name.toLowerCase() === 'set-cookie' && index > 0 ? part
        : part.replace(/=([\s\S]*)$/, (_, content: string) => `=${redacted(content)}`),
    ).join(';')).join('\n');
  }
  return redacted(value);
}

function maskString(value: string): string {
  if (/^https?:\/\//i.test(value)) return maskUrl(value);
  if (/^\s*[\[{]/.test(value)) {
    try {
      const body: unknown = JSON.parse(value);
      const masked = JSON.stringify(maskCredentials(body));
      if (masked !== JSON.stringify(body)) return masked;
    } catch {
      // A raw CDP string can be arbitrary text.
    }
    return value;
  }
  if (!value.includes('=') || !value.split('&').every((field) =>
    field === '' || /^[\p{L}\p{N}_.%+\[\]-]+(?:=.*)?$/su.test(field))) return value;
  const fields = new URLSearchParams(value);
  if (![...fields.keys()].some(secret)) return value;
  maskParameters(fields);
  return fields.toString();
}

export function maskCredentials(value: unknown): unknown {
  if (typeof value === 'string') return maskString(value);
  if (Array.isArray(value)) return value.map(maskCredentials);
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(record).map(([name, content]) => {
    if (name === 'value' && typeof record.name === 'string') {
      if (typeof record.domain === 'string') return [name, redacted(content)];
      if (secret(record.name)) return [name, maskHeader(record.name, content)];
    }
    if (name === 'cookies' && Array.isArray(content)) return [name, content.map(maskCredentials)];
    if (name === 'cookie' && typeof content === 'object') return [name, maskCredentials(content)];
    return [name, secret(name) ? maskHeader(name, content) : maskCredentials(content)];
  }));
}

export function contentType(headers?: Record<string, unknown>) {
  const value = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
  return typeof value === 'string' ? value : undefined;
}

function multipartBody(body: string, type: string): string | undefined {
  const boundary = /(?:^|;)\s*boundary\s*=\s*(?:"([0-9A-Za-z'()+_,.\/:=? -]{1,70})"|([0-9A-Za-z'()+_,.\/:-]{1,70}))\s*(?=;|$)/i.exec(type);
  const delimiter = '--' + (boundary?.[1] ?? boundary?.[2] ?? '');
  if (!boundary || !body.startsWith(delimiter)) return;
  const parts = body.slice(delimiter.length).split('\r\n' + delimiter);
  const ending = parts.pop();
  if (ending === undefined || !/^--(?:\r\n)?$/.test(ending)) return;
  const masked: string[] = [];
  for (const part of parts) {
    const split = part.indexOf('\r\n\r\n');
    if (!part.startsWith('\r\n') || split < 0) return;
    const headers = new Map<string, string>();
    for (const line of part.slice(2, split).split('\r\n')) {
      const header = /^(content-disposition|content-type):[ \t]*([^\r\n]+)$/i.exec(line);
      if (!header || headers.has(header[1].toLowerCase())) return;
      headers.set(header[1].toLowerCase(), header[2]);
    }
    const disposition = /^form-data;\s*name=(?:"([^"\\\r\n]+)"|([\w.-]+))(?:;\s*filename="([^"\\\r\n]*)")?\s*$/i.exec(headers.get('content-disposition') ?? '');
    if (!disposition) return;
    const name = disposition[1] ?? disposition[2];
    const file = disposition[3];
    const value = part.slice(split + 4);
    const safe = secret(name) || file !== undefined ? redacted(value) : maskBody(value, headers.get('content-type'));
    if (safe === undefined) return;
    const fields = part.slice(0, split + 4);
    const safeFields = file === undefined ? fields
      : fields.replace(/^(content-disposition:[^\r\n]*;\s*filename=")[^"\r\n]*"/im, `$1${redacted(file)}"`);
    masked.push(safeFields + safe);
  }
  return delimiter + [...masked, ending].join('\r\n' + delimiter);
}

/** Masks complete bodies before callers shorten previews. Undefined suppresses ambiguous structured data. */
export function maskBody(body: string | undefined, type = ''): string | undefined {
  if (body === undefined) return;
  const mime = type.split(';', 1)[0].trim().toLowerCase();
  if (mime.startsWith('multipart/')) return mime === 'multipart/form-data' ? multipartBody(body, type) : undefined;
  if (/^--[^\r\n]+\r?\n/.test(body) && /^content-disposition:/im.test(body)) return;
  try {
    if (/\/(?:x-)?ndjson$/.test(mime) || mime === 'application/jsonl') {
      const lines = body.split('\n').map((line) => line.trim() ? maskBody(line, 'application/json') : line);
      return lines.includes(undefined) ? undefined : lines.join('\n');
    }
    if (mime === 'application/json' || mime.endsWith('+json') || /^\s*[\[{]/.test(body)) {
      const json: unknown = JSON.parse(body);
      const masked = JSON.stringify(maskCredentials(json));
      return masked === JSON.stringify(json) ? body : masked;
    }
    if (mime === 'application/x-www-form-urlencoded') {
      if (!body.split('&').every((field) => field === '' || field.includes('='))) return;
      // URLSearchParams accepts broken escapes and invalid UTF-8, which can obscure field names.
      decodeURIComponent(body);
      const fields = new URLSearchParams(body);
      if (![...fields.keys()].some(secret)) return body;
      maskParameters(fields);
      return fields.toString();
    }
    return maskString(body);
  } catch {
    return undefined;
  }
}
