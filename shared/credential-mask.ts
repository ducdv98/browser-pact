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

/** Masked parameters go to the end, grouped by name: saved URLs are compared in this form. */
function maskParameters(params: URLSearchParams) {
  const open: [string, string][] = [];
  const masked = new Map<string, [string, string][]>();
  for (const [name, value] of params) {
    if (!secret(name)) open.push([name, value]);
    else if (masked.has(name)) masked.get(name)!.push([name, maskUrlValue(value)]);
    else masked.set(name, [[name, maskUrlValue(value)]]);
  }
  return new URLSearchParams([...open, ...[...masked.values()].flat()]).toString();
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
    if ([...url.searchParams.keys()].some(secret)) url.search = maskParameters(url.searchParams);
    if (url.hash.includes('=')) {
      const separator = url.hash.indexOf('?');
      const prefix = separator === -1 ? '' : url.hash.slice(1, separator + 1);
      const params = new URLSearchParams(url.hash.slice(separator === -1 ? 1 : separator + 1));
      if ([...params.keys()].some(secret)) url.hash = prefix + maskParameters(params);
    }
    return url.href;
  } catch {
    return value;
  }
}

function maskHeader(name: string, value: unknown): unknown {
  if (typeof value !== 'string') return redacted(value);
  if (/^(?:proxy-)?authorization$/i.test(name)) {
    const match = /^(\S+)\s+(\S[^]*)$/.exec(value);
    return match ? `${match[1]} ${redacted(match[2])}` : redacted(value);
  }
  if (name.toLowerCase() === 'cookie' || name.toLowerCase() === 'set-cookie') {
    return value.split('\n').map((line) => line.split(';').map((part, index) => {
      if (name.toLowerCase() === 'set-cookie' && index > 0) return part;
      const separator = part.indexOf('=');
      const content = separator === -1 ? part.trimStart() : part.slice(separator + 1);
      return separator === -1 && !content ? part : part.slice(0, part.length - content.length) + redacted(content);
    }).join(';')).join('\n');
  }
  return redacted(value);
}

/** Masks a full or relative URL, and keeps one without credentials as written. */
function maskAddress(value: string) {
  if (/^(?:https?|wss?):/i.test(value)) {
    try {
      const { href } = new URL(value);
      const masked = maskUrl(href);
      return masked === href ? value : masked;
    } catch {
      return value;
    }
  }
  const path = value.slice(0, value.search(/[?#]/));
  const origin = 'http://relative.invalid/';
  const { href } = new URL(origin + value.slice(path.length));
  const masked = maskUrl(href);
  return masked === href ? value : path + masked.slice(origin.length);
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
  const key = /(\\{0,15})"((?:[^"\\]|\\{1,16}(?:u[0-9a-f]{4}|[bfnrt/])){1,256})\1"\s*:\s*/gi;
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

const multipartStart = /(?:^|\n)--([^\r\n]{1,200})\r?\n[\w-]+:/;

function isBinary(text: string) {
  return /[\0-\x08\x0e-\x1f]/.test(text.slice(0, 1024));
}

function maskMultipart(text: string) {
  const start = multipartStart.exec(text);
  if (!start) return text;
  const delimiter = '\n--' + start[1].trimEnd();
  // A line that only begins like the boundary belongs to the field.
  const parts: string[] = [];
  for (const piece of ('\n' + text).split(delimiter)) {
    if (!parts.length || /^(?:--)?[ \t]*(?:\r?\n|$)/.test(piece)) parts.push(piece);
    else parts.push(parts.pop() + delimiter + piece);
  }
  return parts.map((part, index) => {
    if (index === 0) return part;
    const blank = /\r?\n\r?\n/.exec(part);
    if (!blank) return part;
    const content = blank.index + blank[0].length;
    const head = part.slice(0, content);
    const fields = head.replace(/\r?\n[ \t]+/g, ' ');
    const type = /^content-type:([^\r\n]*)/im.exec(fields)?.[1] ?? '';
    const disposition = /^content-disposition:([^\r\n]*)/im.exec(fields)?.[1] ?? '';
    // Reading every parameter in order keeps a name inside a quoted file name from being taken for the field name.
    const parameters = [...disposition.matchAll(/;\s*([\w*]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;"]*))/g)]
      .map(([, name, quoted, plain]) => ({ name: name.toLowerCase(), value: (quoted ?? plain).trim() }));
    const sensitive = parameters.some(({ name, value }) => /^name\*?$/.test(name) && secret(value));
    const file = parameters.some(({ name }) => /^filename\*?$/.test(name));
    // The line end before the next delimiter belongs to the delimiter.
    const end = part.endsWith('\r') ? part.length - 1 : part.length;
    const value = part.slice(content, end);
    if (!sensitive && file && isBinary(value)) return part;
    return head + (sensitive ? redacted(value) : maskValue(value, type) ?? maskFormLines(value, type) ?? value) + part.slice(end);
  }).join(delimiter).slice(1);
}

/** Masks fields in place, so the other fields stay as they were sent. */
function maskForm(text: string): string {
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
const formLine = new RegExp(`^${formName}=`, 'u');
const jsonGuard = /^(?:\)\]\}'[^\n]*\n|for\s*\(;;\);|while\s*\(1\);)?/;

/** Masks a text that is one URL, one JSON value or, by its type, a form. Undefined for other text. */
function maskValue(value: string, type = ''): string | undefined {
  if (/^\s*application\/x-www-form-urlencoded\s*(?:;|$)/i.test(type)) return maskForm(value);
  if (/^(?:https?|wss?):\/\//i.test(value) || /^[^\s?#=&]*[?#]\S*$/.test(value)) return maskAddress(value);
  // Some sites put a line of script before JSON, so that other sites cannot load it.
  const guard = jsonGuard.exec(value)![0];
  const json = value.slice(guard.length);
  if (/^\s*[\[{]/.test(json)) return guard + maskJson(json);
}

/** Masks a text/plain form, which starts each field on its own line. Undefined for other text. */
function maskFormLines(text: string, type: string) {
  const lines = text.split(/(?<=\n)/);
  // Without the type, only a text with nothing but fields is taken for a form.
  const isForm = /^\s*text\/plain\s*(?:;|$)/i.test(type) ? lines[0].includes('=')
    : lines.every((line) => !line.trim() || formLine.test(line));
  if (!lines[0].endsWith('\n') || !isForm) return;
  let result = '';
  let hidden: string | undefined;
  const reveal = () => {
    if (hidden === undefined) return;
    const content = hidden.trimEnd();
    result += redacted(content) + hidden.slice(content.length);
    hidden = undefined;
  };
  for (const line of lines) {
    const separator = line.indexOf('=');
    const name = line.slice(0, Math.max(separator, 0));
    if (!name || name !== name.trim()) {
      // A line without a name goes on with the field before it.
      if (hidden === undefined) result += line;
      else hidden += line;
      continue;
    }
    reveal();
    if (secret(name)) {
      result += name + '=';
      hidden = line.slice(separator + 1);
    } else result += line;
  }
  reveal();
  return result;
}

/** Masks UTF-16 that Chrome read as UTF-8, so that a zero stands beside most characters. */
function maskWide(value: string, mask: (text: string) => string | undefined) {
  const { text, encode } = decodeText(toBinary(value))!;
  const masked = mask(text);
  if (masked === undefined || masked === text) return masked && value;
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(toBytes(encode(masked)));
}

const wideText = /^(?:[\x01-\x7f]\0|\0[\x01-\x7f])/;

/** Masks the credentials in a text of any kind. Text without credentials comes back unchanged. */
function maskText(value: string, type = ''): string {
  if (value.startsWith('\ufeff')) return '\ufeff' + maskText(value.slice(1), type);
  if (wideText.test(value)) return maskWide(value, (text) => maskText(text, type))!;
  const masked = maskValue(value, type);
  if (masked !== undefined) return masked;
  if (/^content-disposition:/im.test(value) && multipartStart.test(value)) return maskMultipart(value);
  if (!value.includes('=')) return value;
  return maskFormLines(value, type)
    ?? (value.split('&').every((field) => field === '' || formField.test(field)) ? maskForm(value) : value);
}

function toBytes(binary: string) {
  return Uint8Array.from({ length: binary.length }, (_, index) => binary.charCodeAt(index));
}

/** The UTF-8 bytes of a text, held as one character each. */
function toBinary(text: string) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return binary;
}

/** Reads bytes, held as one character each, as text. Undefined for what is clearly not text. */
export function decodeText(binary: string): { text: string; encode: (text: string) => string } | undefined {
  const little = /^(?:\xff\xfe|[^\0]\0)/.test(binary);
  if (little || /^(?:\xfe\xff|\0[^\0])/.test(binary)) {
    return {
      text: new TextDecoder(little ? 'utf-16le' : 'utf-16be', { ignoreBOM: true }).decode(toBytes(binary)),
      encode: (text) => Array.from({ length: text.length }, (_, index) => {
        const code = text.charCodeAt(index);
        const [low, high] = [String.fromCharCode(code & 255), String.fromCharCode(code >> 8)];
        return little ? low + high : high + low;
      }).join(''),
    };
  }
  // A form may hold a binary file, so only other bodies are judged by their first bytes.
  if (isBinary(binary) && !multipartStart.test(binary)) return;
  try {
    return {
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(toBytes(binary)),
      encode: toBinary,
    };
  } catch {
    // Another character set: names and structure are ASCII, and one character per byte keeps the rest intact.
    return {
      text: binary,
      // Masked JSON may spell out a character that was an escape and does not fit in one byte.
      encode: (text) => text.replace(/[^\0-\xff]/g, (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')),
    };
  }
}

function maskBase64(value: string, type?: string) {
  let binary: string;
  try { binary = atob(value); } catch { return maskText(value, type); }
  const decoded = decodeText(binary);
  if (!decoded) return value;
  const masked = maskText(decoded.text, type);
  return masked === decoded.text ? value : btoa(decoded.encode(masked));
}

function maskHeaderText(text: string) {
  return text.replace(/^([^\s:]+)(:[ \t]*)([^\r\n]*(?:\r?\n[ \t][^\r\n]*)*)/gm, (_, name: string, separator: string, value: string) =>
    name + separator + String(secret(name) ? maskHeader(name, value) : maskText(value)));
}

/** Mask pasted headers in prose or indented blocks, including their folded credentials. */
export function maskHeadersInProse(text: string) {
  const header = /^[ \t]*([^\s:]+):[ \t]*([^\r\n]*)/gm;
  const continuation = /(?:\r?\n[ \t][^\r\n]*)*/y;
  let result = '';
  let copied = 0;
  for (let match = header.exec(text); match; match = header.exec(text)) {
    const [line, name, value] = match;
    let safeValue: string;
    if (secret(name)) {
      continuation.lastIndex = header.lastIndex;
      safeValue = String(maskHeader(name, value + continuation.exec(text)![0]));
      header.lastIndex = continuation.lastIndex;
    } else {
      // Ordinary prose can introduce an indented header. Leave that line for the next match.
      safeValue = maskText(value);
    }
    result += text.slice(copied, match.index + line.length - value.length) + safeValue;
    copied = header.lastIndex;
  }
  return result + text.slice(copied);
}

/** Whether Chrome gives this field of a browser protocol object as base64. */
function isBase64Field(name: string, record: Record<string, unknown>) {
  return record.base64Encoded === true && /^(?:content|data|postData)$/.test(name) ||
    // A cached response has no flag. Text that is not base64 is masked as text.
    name === 'body' && record.base64Encoded !== false || name === 'bytes' || name === 'bufferedData' ||
    name === 'data' && typeof record.dataLength === 'number' || name === 'payloadData' && record.opcode === 2;
}

export function maskCredentials(value: unknown): unknown {
  return maskContent(value);
}

function isBrowserCookie(value: unknown) {
  return typeof (value as { domain?: unknown } | null)?.domain === 'string';
}

function maskContent(value: unknown, bodyType?: string): unknown {
  if (typeof value === 'string') return maskText(value);
  if (Array.isArray(value)) return value.map((item) => maskContent(item));
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const responseType = contentType(record.responseHeaders as Record<string, unknown> | undefined);
  const requestType = contentType((record.headers ?? record.requestHeaders) as Record<string, unknown> | undefined);
  return Object.fromEntries(Object.entries(record).map(([name, content]) => {
    if (name === 'value' && typeof record.name === 'string') {
      if (typeof record.domain === 'string') return [name, redacted(content)];
      if (secret(record.name)) return [name, maskHeader(record.name, content)];
    }
    if (name === 'cookies' && Array.isArray(content) && content.every(isBrowserCookie)) return [name, content.map((item) => maskContent(item))];
    if (name === 'cookie' && (content === null || isBrowserCookie(content))) return [name, maskContent(content)];
    // Chrome gives the parts of a request body beside its headers.
    if (name === 'postDataEntries' && Array.isArray(content)) {
      return [name, content.map((entry) => typeof entry?.bytes === 'string' ? { ...entry, bytes: maskBase64(entry.bytes, requestType) } : entry)];
    }
    if (typeof content === 'string') {
      if (/^(?:request|response)?headersText$/i.test(name)) return [name, maskHeaderText(content)];
      if (isBase64Field(name, record)) return [name, maskBase64(content, bodyType ?? requestType)];
      if (name === 'body') return [name, maskText(content, bodyType)];
      if (name === 'postData') return [name, maskText(content, requestType)];
    }
    return [name, secret(name) ? maskHeader(name, content) : maskContent(content, name === 'body' ? responseType : undefined)];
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
  if (wideText.test(body)) return maskWide(body, (text) => maskBody(text, type));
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
    return maskText(body, type);
  } catch {
    return undefined;
  }
}
