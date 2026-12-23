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
  if (!/^(?:https?|wss?):\/\//i.test(value)) return value;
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
        : part.replace(/^(\s*[^=]*=)?([\s\S]*)$/, (_, name: string | undefined, content: string) =>
          name === undefined && !content.trim() ? content
            : name === undefined ? content.replace(/\S[\s\S]*/, redacted) : name + redacted(content)),
    ).join(';')).join('\n');
  }
  return redacted(value);
}

/** Masks a URL that may lack a scheme and host, and keeps one without credentials as written. */
function maskAddress(value: string) {
  const relative = value.startsWith('/');
  const origin = 'http://relative.invalid';
  try {
    const { href } = new URL(value, relative ? origin : undefined);
    const masked = maskUrl(href);
    if (masked === href) return value;
    return !relative ? masked : value.startsWith('//') ? masked.slice('http:'.length) : masked.replace(origin, '');
  } catch {
    return value;
  }
}

function maskJson(value: string): string {
  try {
    const body: unknown = JSON.parse(value);
    const masked = JSON.stringify(maskCredentials(body));
    return masked === JSON.stringify(body) ? value : masked;
  } catch {
    // Not one complete JSON value: records on separate lines, a guard before the value, or a cut body.
  }
  const lines = value.split('\n');
  if (lines.length > 1) {
    try {
      const first: unknown = JSON.parse(lines[0]);
      if (first && typeof first === 'object') return lines.map((line) => line.trim() ? maskJson(line) : line).join('\n');
    } catch {
      // The value itself spans several lines.
    }
  }
  return maskBrokenJson(value);
}

/** The end of a JSON string whose quotes are written with `escapes` backslashes, as in JSON inside a JSON string. */
function jsonStringEnd(text: string, start: number, escapes: number) {
  for (let quote = text.indexOf('"', start); quote !== -1; quote = text.indexOf('"', quote + 1)) {
    let end = quote;
    while (end > start && text[end - 1] === '\\') end--;
    const run = quote - end;
    if (run < escapes) return end;
    if ((run - escapes) % (2 * (escapes + 1)) === 0) return quote - escapes;
  }
  return text.length;
}

function jsonValueEnd(text: string, start: number, escapes: number) {
  const quote = '\\'.repeat(escapes) + '"';
  if (text.startsWith(quote, start)) {
    return Math.min(text.length, jsonStringEnd(text, start + quote.length, escapes) + quote.length);
  }
  let depth = 0;
  for (let at = start; at < text.length; at++) {
    const char = text[at];
    if (depth && text.startsWith(quote, at)) at = jsonStringEnd(text, at + quote.length, escapes) + quote.length - 1;
    else if (char === '{' || char === '[') depth++;
    else if (depth && (char === '}' || char === ']')) { if (--depth === 0) return at + 1; }
    else if (!depth && /[\s,}\]"\\]/.test(char)) return at;
  }
  return text.length;
}

/** Masks the values after sensitive keys in JSON that does not parse, up to the end of a cut value. */
function maskBrokenJson(text: string) {
  const key = /(\\{0,15})"((?:[^"\\]|\\+u[0-9a-f]{4}){1,256})\1"\s*:\s*/gi;
  let result = '';
  let copied = 0;
  for (let match = key.exec(text); match; match = key.exec(text)) {
    const name = match[2].replace(/\\+u([0-9a-f]{4})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
    const start = key.lastIndex;
    if (!secret(name) || start === text.length) continue;
    const quote = match[1] + '"';
    const end = jsonValueEnd(text, start, match[1].length);
    let content = text.slice(start, end);
    if (content.startsWith(quote)) {
      content = content.slice(quote.length);
      if (content.endsWith(quote) && jsonStringEnd(text, start + quote.length, match[1].length) < end) content = content.slice(0, -quote.length);
      try { content = JSON.parse(`"${content}"`); } catch { /* A cut escape counts as written. */ }
    }
    result += text.slice(copied, start) + quote + maskUrlValue(content) + quote;
    copied = key.lastIndex = end;
  }
  return result + text.slice(copied);
}

function maskMultipart(text: string) {
  const start = /^(?:\r?\n)*--([^\r\n]{1,200})\r?\n/.exec(text);
  if (!start) return text;
  const delimiter = '\n--' + start[1];
  return ('\n' + text).split(delimiter).map((part, index) => {
    if (index === 0) return part;
    const blank = /\r?\n\r?\n/.exec(part);
    if (!blank) return part;
    const content = blank.index + blank[0].length;
    const head = part.slice(0, content);
    const disposition = /^content-disposition:([^\r\n]*)/im.exec(head)?.[1] ?? '';
    // Reading every parameter in order keeps a name inside a quoted file name from being taken for the field name.
    const names = [...disposition.matchAll(/;\s*([\w*]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;"]*))/g)]
      .filter(([, parameter]) => /^name\*?$/i.test(parameter)).map(([, , quoted, plain]) => (quoted ?? plain).trim());
    // The line end before the next delimiter belongs to the delimiter.
    const end = part.endsWith('\r') ? part.length - 1 : part.length;
    const value = part.slice(content, end);
    return head + (names.some(secret) ? redacted(value) : maskValue(value) ?? value) + part.slice(end);
  }).join(delimiter).slice(1);
}

/** Masks fields in place, so the other fields stay as they were sent. */
function maskForm(text: string) {
  return text.split('&').map((field) => {
    const separator = field.indexOf('=');
    if (separator === -1) return field;
    const [[name, value]] = new URLSearchParams(field);
    const masked = secret(name) ? maskUrlValue(value) : maskValue(value) ?? value;
    return masked === value ? field : field.slice(0, separator) + new URLSearchParams({ '': masked });
  }).join('&');
}

const formName = String.raw`[\p{L}\p{N}_.*%+\[\]-]+`;
const formField = new RegExp(`^${formName}(?:=.*)?$`, 'su');
const formLine = new RegExp(`^(${formName})=(.*)$`, 'su');

/** Masks a text that is one URL or JSON. Undefined for other text. */
function maskValue(value: string) {
  if (/^(?:(?:https?|wss?):\/\/|\/\S*$)/i.test(value)) return maskAddress(value);
  if (/^(?:\)\]\}'[^\n]*\n|for\s*\(;;\);|while\s*\(1\);)?\s*[\[{]/.test(value)) return maskJson(value);
}

/** Masks the credentials in a text of any kind. Text without credentials comes back unchanged. */
function maskText(value: string, type = ''): string {
  const masked = maskValue(value);
  if (masked !== undefined) return masked;
  if (/^\s*--[^\r\n]{1,200}\r?\n/.test(value) && /^content-disposition:/im.test(value)) return maskMultipart(value);
  if (!value.includes('=')) return value;
  if (/^\s*application\/x-www-form-urlencoded\s*(?:;|$)/i.test(type)) return maskForm(value);
  // A text/plain form has one field on each line.
  const lines = value.split(/(\r?\n)/);
  if (lines.length > 3 && lines.every((line) => !line.trim() || formLine.test(line))) {
    return lines.map((line) => {
      const [, name, content] = formLine.exec(line) ?? [];
      return name !== undefined && secret(name) ? `${name}=${redacted(content)}` : line;
    }).join('');
  }
  return value.split('&').every((field) => field === '' || formField.test(field)) ? maskForm(value) : value;
}

/** Reads bytes, held as one character each, as text. Undefined for what is clearly not text. */
function decodeText(binary: string): { text: string; encode: (text: string) => string } | undefined {
  const bytes = (length = binary.length) => Uint8Array.from({ length }, (_, index) => binary.charCodeAt(index));
  const little = /^(?:\xff\xfe|[^\0]\0)/.test(binary);
  if (little || /^(?:\xfe\xff|\0[^\0])/.test(binary)) {
    return {
      text: new TextDecoder(little ? 'utf-16le' : 'utf-16be', { ignoreBOM: true }).decode(bytes()),
      encode: (text) => Array.from({ length: text.length }, (_, index) => {
        const code = text.charCodeAt(index);
        const [low, high] = [String.fromCharCode(code & 255), String.fromCharCode(code >> 8)];
        return little ? low + high : high + low;
      }).join(''),
    };
  }
  // A form may hold a binary file, so only other bodies are judged by their first bytes.
  if (!/^\s*--/.test(binary) && /[\0-\x08\x0e-\x1f]/.test(binary.slice(0, 1024))) return;
  try {
    return {
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes()),
      encode: (text) => {
        const encoded = new TextEncoder().encode(text);
        let result = '';
        for (let at = 0; at < encoded.length; at += 8192) result += String.fromCharCode(...encoded.subarray(at, at + 8192));
        return result;
      },
    };
  } catch {
    // Another character set: names and structure are ASCII, and one character per byte keeps the rest intact.
    return { text: binary, encode: (text) => text };
  }
}

function maskBase64(value: string) {
  let binary: string;
  try { binary = atob(value); } catch { return maskText(value); }
  const decoded = decodeText(binary);
  if (!decoded) return value;
  const masked = maskText(decoded.text);
  return masked === decoded.text ? value : btoa(decoded.encode(masked));
}

function maskHeaderText(text: string) {
  return text.replace(/^([^\s:]+)(:[ \t]*)([^\r\n]*)/gm, (line, name: string, separator: string, value: string) =>
    name + separator + String(secret(name) ? maskHeader(name, value) : maskText(value)));
}

/** Whether Chrome gives this field of a browser protocol object as base64. */
function isBase64Field(name: string, record: Record<string, unknown>) {
  return record.base64Encoded === true && /^(?:body|content|data|postData)$/.test(name) || name === 'bytes' || name === 'bufferedData' ||
    name === 'data' && typeof record.dataLength === 'number' || name === 'payloadData' && record.opcode === 2;
}

export function maskCredentials(value: unknown): unknown {
  if (typeof value === 'string') return maskText(value);
  if (Array.isArray(value)) return value.map(maskCredentials);
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const requestType = contentType((record.headers ?? record.requestHeaders) as Record<string, unknown> | undefined);
  return Object.fromEntries(Object.entries(record).map(([name, content]) => {
    if (name === 'value' && typeof record.name === 'string') {
      if (typeof record.domain === 'string') return [name, redacted(content)];
      if (secret(record.name)) return [name, maskHeader(record.name, content)];
    }
    if (name === 'cookies' && Array.isArray(content)) return [name, content.map(maskCredentials)];
    if (name === 'cookie' && typeof content === 'object') return [name, maskCredentials(content)];
    if (typeof content === 'string') {
      if (/^(?:request|response)?headersText$/i.test(name)) return [name, maskHeaderText(content)];
      if (isBase64Field(name, record)) return [name, maskBase64(content)];
      if (name === 'postData') return [name, maskText(content, requestType)];
    }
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
      return maskForm(body);
    }
    return maskText(body);
  } catch {
    return undefined;
  }
}
