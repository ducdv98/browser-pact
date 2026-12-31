/** Light and dark, in that order. */
export const dockColors = {
  canvas: ['#f6f7f3', '#101415'],
  selected: ['#e4e8e2', '#252b2b'],
  control: ['#788279', '#75817b'],
  text: ['#202722', '#dde3df'],
  muted: ['#565f58', '#9da7a2'],
  accent: ['#21635b', '#9bc6b9'],
  error: ['#a23e35', '#eb9181'],
} as const;

const tokens = Object.entries(dockColors).map(([name, [light, dark]]) => `--${name}: light-dark(${light}, ${dark});`).join(' ');

export const overlayStyles = `
  :host {
    all: initial !important;
    position: fixed !important;
    inset: 0 !important;
    width: auto !important;
    height: auto !important;
    max-width: none !important;
    max-height: none !important;
    margin: 0 !important;
    padding: 0 !important;
    border: 0 !important;
    overflow: visible !important;
    background: transparent !important;
    pointer-events: none !important;
  }
  :host::backdrop { pointer-events: none !important; background: transparent !important; }
  :host([data-capture]) :not(.blocker, .pick-cover, .modal-probe) { visibility: hidden !important; }
  .blocker { position: absolute; inset: 0; pointer-events: auto; touch-action: none; }
  .pick-cover { position: absolute; inset: 0; pointer-events: auto; touch-action: none; cursor: crosshair; }
  .modal-probe { position: absolute; z-index: 1; inset: 0; pointer-events: auto; }
  .dock {
    color-scheme: light dark;
    ${tokens}
    position: absolute;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 8px;
    width: max-content;
    max-width: 100vw;
    max-height: 100vh;
    overflow: auto;
    padding: 8px 10px;
    border: 1px solid var(--control);
    border-radius: 6px;
    box-shadow: 0 2px 8px #0003;
    background: var(--canvas);
    color: var(--text);
    font: 13px/1.35 system-ui, sans-serif;
    pointer-events: auto;
  }
  .dock.tucked { padding: 4px; }
  .heading { display: flex; align-items: center; gap: 6px; overflow-wrap: anywhere; font-weight: 650; }
  .mark { min-width: 18px; padding: 0 3px; box-sizing: border-box; border-radius: 4px; background: var(--text); color: var(--canvas); font-size: 11px; line-height: 18px; text-align: center; }
  .rec { padding: 0 6px; color: var(--error); font-weight: 650; }
  .line2 { overflow-wrap: anywhere; max-width: 320px; color: var(--muted); }
  .controls { display: flex; flex-wrap: wrap; gap: 4px; }
  .controls:not(:empty) { margin-top: 6px; }
  .grip { cursor: grab; padding: 8px 3px; color: var(--muted); user-select: none; touch-action: none; }
  button { font: inherit; font-weight: 600; padding: 3px 8px; border: 1px solid var(--control); border-radius: 6px; background: var(--canvas); color: var(--text); cursor: pointer; }
  button:hover { background: var(--selected); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  button.main { border-color: var(--text); background: var(--text); color: var(--canvas); }
  button.stop { color: var(--error); }
  .product { display: inline-block; width: 16px; height: 16px; margin-right: 6px; vertical-align: -3px; }
  [hidden] { display: none !important; }
  @media (forced-colors: active) {
    .dock { background: Canvas; color: CanvasText; border-color: CanvasText; }
    .line2, .grip, .rec { color: CanvasText; }
    .mark { border: 1px solid CanvasText; background: Canvas; color: CanvasText; }
    button, button.stop, button:hover { border-color: ButtonText; background: ButtonFace; color: ButtonText; }
    button.main, button.main:hover { forced-color-adjust: none; border-color: Highlight; background: Highlight; color: HighlightText; }
    button:focus-visible { outline-color: Highlight; }
  }
`;
