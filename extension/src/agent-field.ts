import type { DockState } from './dock.ts';
import type { CursorUpdate } from './overlay-messages.ts';
import { ambientFrameMs, falloff, rippleRadius, shouldRequestFrame } from './agent-field-math.ts';
import { createCanvasRenderer, createWebGLRenderer } from './agent-field-renderer.ts';
import type { FieldRenderer, RGB } from './agent-field-renderer.ts';
import { listen } from './kept-listeners.ts';

const spacing = 8;
const trailSamples = 15;
const trailLag = 55;
const trailDecay = 260;
const rippleDuration = 920;
const trailReach = 115;

type Sample = { x: number; y: number; time: number };
type Control = DockState['control'] | undefined;

function noise(x: number, y: number) {
  const value = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

class DotGrid {
  private columns = 0;
  private rows = 0;
  private dots = new Float32Array();
  private grain = new Float32Array();
  private waves = new Float32Array();

  resize(width: number, height: number) {
    this.columns = Math.ceil(width / spacing);
    this.rows = Math.ceil(height / spacing);
    const size = this.rows * this.columns;
    this.dots = new Float32Array(4 * size);
    this.grain = new Float32Array(size);
    this.waves = new Float32Array(size);
    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.columns; col++) {
        const index = row * this.columns + col;
        this.grain[index] = 0.7 * noise(col, row) + 0.3 * noise(2 * col, 2 * row + 1);
        this.waves[index] = (0.78 * col + row) * 0.12;
      }
    }
  }

  sample(time: number, trail: Sample[], ripples: Sample[]) {
    const phase = time * 0.0035;
    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.columns; col++) {
        const index = row * this.columns + col;
        const base = index * 4;
        const crest = (1 + Math.sin(this.waves[index] - phase)) / 2;
        this.dots[base] = spacing * (col + 0.5);
        this.dots[base + 1] = spacing * (row + 0.5);
        this.dots[base + 2] = 0.55 + 0.4 * crest + 0.2 * this.grain[index];
        this.dots[base + 3] = 0.045 + 0.09 * crest * crest;
      }
    }
    for (const sample of trail) {
      const age = time - sample.time - trailLag;
      if (age < 0 || age >= trailDecay) continue;
      const strength = 0.45 * (1 - age / trailDecay);
      this.near(sample, trailReach, (base, _dx, _dy, distance) => {
        const reveal = strength * falloff(distance / trailReach);
        this.dots[base + 2] = Math.max(this.dots[base + 2], 0.7 + reveal * 2);
        this.dots[base + 3] = Math.max(this.dots[base + 3], reveal * (0.7 + this.grain[base / 4]));
      });
    }
    for (const sample of ripples) {
      const age = time - sample.time;
      const radius = rippleRadius(age / 1000);
      this.near(sample, radius + 18, (base, dx, dy, distance) => {
        const delta = radius - distance;
        const light = falloff(Math.abs(delta) / 18) * Math.max(0, 1 - age / rippleDuration);
        if (delta >= 0 && distance > 0) {
          // The passing ring kicks each dot radially, then leaves it oscillating back into place.
          const elapsed = delta / 200;
          const push = 7 * Math.exp(-12 * elapsed) * Math.sin(38 * elapsed);
          this.dots[base] += dx / distance * push;
          this.dots[base + 1] += dy / distance * push;
        }
        this.dots[base + 2] += light * 0.9;
        this.dots[base + 3] = Math.max(this.dots[base + 3], light * 0.8);
      });
    }
    return this.dots;
  }

  private near(sample: Sample, reach: number, visit: (base: number, dx: number, dy: number, distance: number) => void) {
    const left = Math.max(0, Math.floor((sample.x - reach) / spacing));
    const right = Math.min(this.columns - 1, Math.floor((sample.x + reach) / spacing));
    const top = Math.max(0, Math.floor((sample.y - reach) / spacing));
    const bottom = Math.min(this.rows - 1, Math.floor((sample.y + reach) / spacing));
    for (let row = top; row <= bottom; row++) {
      for (let col = left; col <= right; col++) {
        const dx = (col + 0.5) * spacing - sample.x;
        const dy = (row + 0.5) * spacing - sample.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        if (distance <= reach) visit(4 * (row * this.columns + col), dx, dy, distance);
      }
    }
  }
}

function pageInk(prefersDark: boolean): RGB {
  for (const element of [document.body, document.documentElement]) {
    if (!element) continue;
    const color = getComputedStyle(element).backgroundColor.match(/^rgba?\(([^)]+)\)$/);
    if (!color) continue;
    const [r, g, b, alpha = 1] = color[1].split(',').map(Number);
    if (alpha < 0.5) continue;
    return r * 0.2126 + g * 0.7152 + b * 0.0722 < 144 ? [255, 255, 255] : [70, 76, 87];
  }
  const scheme = document.documentElement ? getComputedStyle(document.documentElement).colorScheme : 'normal';
  const dark = scheme.includes('dark') && (prefersDark || !scheme.includes('light'));
  return dark ? [255, 255, 255] : [70, 76, 87];
}

export function createAgentField() {
  const edge = document.createElement('div');
  edge.className = 'edge';
  edge.dataset.testid = 'agent-edge';
  edge.dataset.tone = 'off';
  edge.setAttribute('aria-hidden', 'true');
  const light = document.createElement('div');
  light.className = 'edge-light';
  light.dataset.testid = 'edge-light';
  edge.append(light);
  let canvas = document.createElement('canvas');
  canvas.className = 'field';
  canvas.dataset.testid = 'agent-field';
  canvas.dataset.motion = 'cleared';
  canvas.dataset.rippleCount = '0';
  canvas.setAttribute('aria-hidden', 'true');

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const grid = new DotGrid();
  let reduceMotion = reduced.matches;
  let renderer: FieldRenderer | undefined;
  let preferWebGL = true;
  let control: Control;
  let shown = true;
  /**
   * Without it, the waves stand still. Chrome cannot tell a page that its window is covered, and one that never stops
   * drawing there costs processor time, and can make Chrome on X11 stop drawing the window, so no picture of it comes.
   */
  let front = false;
  let ink: RGB = [70, 76, 87];
  let width = 0;
  let height = 0;
  let scale = 0;
  let clock = 0;
  let tickingSince: number | undefined;
  let lastDraw = -Infinity;
  let timer: number | undefined;
  let frame: number | undefined;
  let fade: Animation | undefined;
  let count = 0;
  let trail: Sample[] = [];
  let ripples: Sample[] = [];

  const visible = () => shown && document.visibilityState === 'visible';
  const driving = () => control === 'AGENT_CONTROL';
  const paused = () => control === 'AGENT_PAUSED';
  const fieldTime = () => clock + (tickingSince === undefined ? 0 : performance.now() - tickingSince);

  function syncClock() {
    if (visible() && driving() && !reduceMotion) {
      tickingSince ??= performance.now();
    } else {
      clock = fieldTime();
      tickingSince = undefined;
    }
  }

  function stop() {
    clearTimeout(timer);
    if (frame !== undefined) cancelAnimationFrame(frame);
    timer = frame = undefined;
  }

  function useCanvasFallback() {
    preferWebGL = false;
    const replacement = canvas.cloneNode() as HTMLCanvasElement;
    canvas.replaceWith(replacement);
    canvas = replacement;
    renderer = createCanvasRenderer(canvas);
    scale = 0;
  }

  function sizeRenderer() {
    if (!renderer && preferWebGL) {
      renderer = createWebGLRenderer(canvas);
      if (renderer) {
        listen(canvas, 'webglcontextlost', () => {
          useCanvasFallback();
          if (renderer) canvas.dataset.renderer = renderer.kind;
          refresh();
        }, { once: true });
      } else {
        useCanvasFallback();
      }
    }
    if (!renderer) return;
    const nextScale = Math.min(devicePixelRatio || 1, 2);
    if (width === innerWidth && height === innerHeight && scale === nextScale) return;
    width = innerWidth;
    height = innerHeight;
    scale = nextScale;
    grid.resize(width, height);
    renderer.resize(width, height, scale);
    canvas.dataset.renderer = renderer.kind;
  }

  function paint() {
    if (!visible()) return;
    syncMotionPreference();
    sizeRenderer();
    const time = reduceMotion ? 0 : fieldTime();
    trail = trail.filter(({ time: start }) => time - start < trailLag + trailDecay);
    ripples = ripples.filter(({ time: start }) => time - start < rippleDuration);
    canvas.dataset.motion = paused() ? 'paused' : reduceMotion ? 'static'
      : trail.length || ripples.length ? 'active' : front ? 'ambient' : 'still';
    renderer?.draw(grid.sample(time, trail, ripples), paused() ? [255, 180, 71] : ink);
    lastDraw = performance.now();
  }

  function schedule() {
    if (!renderer || !visible() || !driving() || reduceMotion || frame !== undefined || timer !== undefined) return;
    const pointerActive = trail.length > 0 || ripples.length > 0;
    if (pointerActive) {
      frame = requestAnimationFrame(() => {
        frame = undefined;
        paint();
        schedule();
      });
    } else if (front) {
      const elapsedMs = performance.now() - lastDraw;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (shouldRequestFrame({
          visible: visible(), reducedMotion: reduceMotion, paused: paused(), settled: true,
          pointerActive: false, elapsedMs: performance.now() - lastDraw,
        })) paint();
        schedule();
      }, Math.max(1, Math.ceil(ambientFrameMs - elapsedMs)));
    }
  }

  function refresh() {
    stop();
    syncClock();
    if (visible() && (driving() || paused())) {
      ink = pageInk(dark.matches);
      paint();
      schedule();
    }
  }

  function clear() {
    fade?.cancel();
    fade = undefined;
    canvas.dataset.motion = 'cleared';
    renderer?.clear();
  }

  function syncMotionPreference() {
    if (reduceMotion === reduced.matches) return false;
    reduceMotion = reduced.matches;
    trail = [];
    ripples = [];
    if (fade) clear();
    syncClock();
    return true;
  }

  listen(window, 'resize', refresh);
  listen(document, 'visibilitychange', () => {
    if (!visible() && fade) clear();
    refresh();
  });
  dark.addEventListener('change', refresh);
  reduced.addEventListener('change', () => { if (syncMotionPreference()) refresh(); });

  return {
    edge,
    canvas,
    setControl(next: Control) {
      const motionChanged = syncMotionPreference();
      if (motionChanged && next === control) refresh();
      if (next === control) return;
      const wasActive = driving() || paused();
      control = next;
      edge.dataset.tone = driving() ? 'red' : paused() ? 'amber' : 'off';
      refresh();
      if (driving() || paused()) {
        fade?.cancel();
        fade = undefined;
        return;
      }
      trail = [];
      ripples = [];
      clock = 0;
      if (next && wasActive && visible() && !reduceMotion && renderer) {
        const animation = canvas.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, fill: 'forwards' });
        fade = animation;
        const finish = () => { if (fade === animation) clear(); };
        animation.onfinish = finish;
        // An animation does not finish while Chrome is not drawing a covered window.
        setTimeout(finish, 500);
      } else {
        clear();
      }
    },
    setFront(value: boolean) {
      if (front === value) return;
      front = value;
      refresh();
    },
    setVisible(value: boolean) {
      if (shown === value) return;
      shown = value;
      edge.hidden = canvas.hidden = !value;
      if (!visible() && fade) clear();
      refresh();
    },
    move({ x, y, eventType }: CursorUpdate) {
      if (!driving() || !Number.isFinite(x) || !Number.isFinite(y) || !visible() || reduced.matches) return;
      const sample = { x, y, time: fieldTime() };
      const tip = trail.at(-1);
      if (!tip || tip.x !== x || tip.y !== y) {
        trail.push(sample);
        if (trail.length > trailSamples) trail.shift();
      }
      if (eventType === 'mousePressed') {
        ripples.push(sample);
        canvas.dataset.rippleCount = String(++count);
      }
      clearTimeout(timer);
      timer = undefined;
      schedule();
    },
  };
}

export const fieldStyles = `
  .edge, .edge-light, .field { position: absolute; inset: 0; pointer-events: none; }
  .edge[data-tone="red"] .edge-light { box-shadow: inset 0 0 24px 4px #e8324f9c; }
  .edge[data-tone="amber"] .edge-light { box-shadow: inset 0 0 24px 4px #ee9a28a8; }
  .field { width: 100%; height: 100%; }
`;
