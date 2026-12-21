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
