/**
 * The scripts of an Agent run in a sandbox of their own, where the functions by which code goes on after it has
 * returned are replaced with ones that can all be stopped at once. Code that does not use them cannot be stopped.
 */

/**
 * Runs in that sandbox before each script of an Agent. The replacements are set on the sandbox's own view of the
 * window and its objects, which neither the page nor browser-pact's other sandbox sees.
 */
export function holdScripts() {
  const slot = Symbol.for('browser-pact.script');
  const sandbox = globalThis as any;
  if (sandbox[slot]) return sandbox[slot].run();
  const view = window as any;
  let halted = false;
  /** Changes with every halt. What was asked for before one is never answered. */
  let generation = 0;
  const stops: (() => void)[] = [];
  const never = () => new Promise<never>(() => {});
  // The bare name and `window.name` lead to the same function.
  const put = (name: string, value: unknown) => { sandbox[name] = value; view[name] = value; };

  for (const [set, cancel] of [['setTimeout', 'clearTimeout'], ['setInterval', 'clearInterval'],
    ['requestAnimationFrame', 'cancelAnimationFrame'], ['requestIdleCallback', 'cancelIdleCallback']]) {
    const start = view[set].bind(view);
    const clear = view[cancel].bind(view);
    const pending = new Set<number>();
    put(set, (callback: unknown, ...rest: unknown[]) => {
      if (halted) return 0;
      const id: number = start(typeof callback !== 'function' ? callback : (...args: unknown[]) => {
        if (set !== 'setInterval') pending.delete(id);
        callback(...args);
      }, ...rest);
      pending.add(id);
      return id;
    });
    put(cancel, (id: number) => { pending.delete(id); clear(id); });
    stops.push(() => { for (const id of pending) clear(id); pending.clear(); });
  }

  /**
   * The outcome of what the script waits for. After a halt there is none: a rejection would run the script's `catch`
   * as surely as a value would run what follows.
   */
  const held = <T>(start: () => Promise<T>): Promise<T> => {
    if (halted) return never();
    const asked = generation;
    return new Promise<T>((resolve, reject) => {
      start().then((value) => { if (asked === generation) resolve(value); },
        (error) => { if (asked === generation) reject(error); });
    });
  };
  const hold = (object: any, name: string) => {
    const native = object[name];
    if (native) object[name] = function (this: unknown, ...args: unknown[]) { return held(() => native.apply(this, args)); };
  };

  const post = view.scheduler.postTask.bind(view.scheduler);
  view.scheduler.postTask = (callback: (...args: unknown[]) => unknown, options?: object) => {
    const asked = generation;
    return held(() => post((...args: unknown[]) => asked === generation ? callback(...args) : undefined, options));
  };
  hold(view.scheduler, 'yield');

  // Ending a request fails what reads its reply.
  for (const name of ['text', 'json', 'arrayBuffer', 'blob', 'formData', 'bytes']) hold(view.Response.prototype, name);
  for (const name of ['ReadableStreamDefaultReader', 'ReadableStreamBYOBReader']) {
    const prototype = view[name]?.prototype;
    if (!prototype) continue;
    hold(prototype, 'read');
    const closed = Object.getOwnPropertyDescriptor(prototype, 'closed')!.get!;
    Object.defineProperty(prototype, 'closed', {
      configurable: true,
      get(this: unknown) { const end: Promise<unknown> = closed.call(this); return held(() => end); },
    });
  }
  const stream = view.ReadableStream.prototype;
  hold(stream, 'pipeTo');
  const { values } = stream;
  stream.values = stream[Symbol.asyncIterator] = function (this: unknown, ...args: unknown[]) {
    const iterator = values.apply(this, args);
    return {
      next: () => held(() => iterator.next()),
      return: (value?: unknown) => held(() => iterator.return(value)),
      [Symbol.asyncIterator]() { return this; },
    };
  };

  const listeners: [any, string, unknown, unknown][] = [];
  const target = view.EventTarget.prototype;
  const { addEventListener: add, removeEventListener: remove } = target;
  target.addEventListener = function (this: unknown, type: string, listener: unknown, options?: unknown) {
    if (halted) return;
    const at = this === undefined || this === null || this === sandbox ? view : this;
    add.call(at, type, listener, options);
    listeners.push([at, type, listener, options]);
  };
  stops.push(() => { for (const [at, type, listener, options] of listeners.splice(0)) remove.call(at, type, listener, options); });

  const observers = new Set<any>();
  for (const name of ['MutationObserver', 'IntersectionObserver', 'ResizeObserver', 'PerformanceObserver']) {
    const prototype = view[name].prototype;
    const { observe } = prototype;
    prototype.observe = function (this: unknown, ...args: unknown[]) {
      if (halted) return;
      observers.add(this);
      return observe.apply(this, args);
    };
  }
  stops.push(() => { for (const observer of observers) observer.disconnect(); observers.clear(); });

  /** Takes its handlers from a request or a stream, and ends it. */
  const end = (object: any, handlers: string[], close: () => void) => {
    for (const name of handlers) object[`on${name}`] = null;
    close();
  };

  const fetch = view.fetch.bind(view);
  const fetches = new Set<AbortController>();
  put('fetch', async (input: any, init?: any) => {
    if (halted) return never();
    const asked = generation;
    const controller = new AbortController();
    fetches.add(controller);
    const own = init?.signal ?? input?.signal;
    try {
      const reply = await fetch(input, { ...init, signal: own ? AbortSignal.any([own, controller.signal]) : controller.signal });
      return asked === generation ? reply : never();
    } catch (error) {
      if (asked === generation) throw error;
      return never();
    }
  });
  stops.push(() => { for (const controller of fetches) controller.abort(); fetches.clear(); });

  const requests = new Set<any>();
  const request = view.XMLHttpRequest.prototype;
  const { send } = request;
  request.send = function (this: unknown, body?: unknown) {
    if (halted) return;
    requests.add(this);
    return send.call(this, body);
  };
  stops.push(() => {
    for (const sent of requests) end(sent, ['readystatechange', 'load', 'loadend', 'progress', 'error', 'abort'], () => sent.abort());
    requests.clear();
  });

  const streams = new Set<any>();
  for (const name of ['WebSocket', 'EventSource']) {
    const Native = view[name];
    const Held = function (url: string, options?: unknown) {
      if (halted) throw new Error('The script was stopped.');
      const stream = options === undefined ? new Native(url) : new Native(url, options);
      streams.add(stream);
      return stream;
    };
    for (const state of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) (Held as any)[state] = Native[state];
    Held.prototype = Native.prototype;
    put(name, Held);
  }
  stops.push(() => {
    for (const stream of streams) end(stream, ['open', 'message', 'error', 'close'], () => stream.close());
    streams.clear();
  });

  sandbox[slot] = {
    run() { halted = false; },
    halt() {
      halted = true;
      generation += 1;
      // Listeners go before the requests end, which would tell them of it.
      for (const stop of stops) stop();
    },
  };
}

/** Stops everything that the Agent's scripts left running in a frame. */
export const HALT_SCRIPTS = "() => { globalThis[Symbol.for('browser-pact.script')]?.halt(); }";
