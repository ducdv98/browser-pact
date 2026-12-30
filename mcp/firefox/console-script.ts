import { Script } from 'node:vm';

/** What a script of the Agent gave: a value, one that JSON cannot hold, or what it threw. */
export type ScriptReply =
  | { value?: unknown; unserializable?: string }
  | { thrown: { type: string; className?: string; subtype?: string; description?: string; value?: unknown } };

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

/** Whether code parses as the body of an async function. Nothing of it runs. */
function parses(body: string) {
  try {
    new AsyncFunction(body);
    return true;
  } catch {
    return false;
  }
}

function parsesAsScript(code: string) {
  try {
    new Script(code);
    return true;
  } catch {
    return false;
  }
}

/** For statements that use `await`: the body that gives the value of the last one, if that is an expression. */
function lastValue(code: string) {
  const source = code.replace(/[\s;]+$/, '');
  for (let at = source.length - 1, tried = 0; at > 0 && tried < 200; at -= 1) {
    if (source[at - 1] !== ';' && source[at - 1] !== '\n') continue;
    const head = source.slice(0, at);
    const tail = source.slice(at);
    if (!tail.trim()) continue;
    // A line that begins like this goes on from the line before, unless a ";" ended that one. Where one did, no "."
    // can follow; in a comment it can.
    if (/^\s*[([`+\-/]/.test(tail) && (!head.trimEnd().endsWith(';') || parses(`${head}.x`))) continue;
    tried += 1;
    const body = `${head}\nreturn [(${tail}\n)];`;
    // Where a statement ends, ")" cannot follow. In a comment or a string it changes nothing.
    if (parses(head) && parses(body) && !parses(`${head})${tail}`)) return body;
  }
}

/** A body that returns the value of the code in a list, so that a promise is not taken for its value on the way. */
function bodyOf(code: string) {
  const expression = `return [(${code}\n)];`;
  if (!/^\s*(?:(?:async\s+)?function|class)\b/.test(code) && parses(expression)) return expression;
  // Statements give the value of the last one, which only `eval` tells.
  if (parsesAsScript(code)) return `return [(0, eval)(${JSON.stringify(code)})];`;
  return lastValue(code) ?? (parses(code) ? `return [await (async () => {\n${code}\n})()];` : undefined);
}

/**
 * The function that runs the Agent's code in the page and returns a `ScriptReply`, or what to answer for code that
 * cannot be parsed.
 */
export function consoleScript(code: string, awaitPromise: boolean): string | Extract<ScriptReply, { thrown: unknown }>['thrown'] {
  const body = bodyOf(code);
  if (body === undefined) {
    let message = 'The code could not be parsed.';
    try { new AsyncFunction(code); } catch (error) { message = (error as Error).message; }
    return { type: 'object', subtype: 'error', className: 'SyntaxError', description: `SyntaxError: ${message}` };
  }
  return `async function() {
  const plain = (value) => typeof value === 'bigint' ? { unserializable: value + 'n' }
    : typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))
      ? { unserializable: Object.is(value, -0) ? '-0' : String(value) }
 : { value: typeof value === 'function' ? {} : value === undefined || typeof value === 'symbol' ? null : value };
  try {
    const [given] = await (async () => {
${body}
    })();
    return plain(${awaitPromise ? 'await given' : "typeof given?.then === 'function' ? {} : given"});
  } catch (error) {
    if (error === null || typeof error !== 'object' || typeof error.message !== 'string') {
      return { thrown: { type: typeof error, ...plain(error) } };
    }
    const name = String(error.name || 'Error');
    const stack = error.stack ? '\\n' + String(error.stack).trimEnd() : '';
    return { thrown: { type: 'object', subtype: 'error', className: name, description: name + ': ' + error.message + stack } };
  }
}`;
}
