/** Light and dark, in that order. */
export const dockColors = {
  fill: ['#eff5f2db', '#172329db'],
  solid: ['#eff5f2', '#172329'],
  ink: ['#202929', '#f3f2ed'],
  onInk: ['#f3f2ed', '#172329'],
  quiet: ['#4c5d57', '#c2d2d0'],
  danger: ['#9d1c24', '#ffb4b6'],
  control: ['#ffffff80', '#ffffff14'],
  hover: ['#ffffffb3', '#00000047'],
  rim: ['#ffffffb3', '#ffffff2e'],
  highlight: ['#ffffffcc', '#ffffff33'],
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
    border: 1px solid var(--rim);
    border-radius: 20px;
    box-shadow: inset 0 1px 0 var(--highlight), 0 0 0 1px #2029291f, 0 8px 28px #0b12143d;
    background: var(--fill);
    backdrop-filter: blur(12px);
    color: var(--ink);
    font: 13px/1.35 system-ui, sans-serif;
    pointer-events: auto;
  }
  .dock.tucked { padding: 4px; border-radius: 999px; }
  .heading { display: flex; align-items: center; gap: 6px; font-weight: 650; }
  .mark { min-width: 18px; padding: 0 3px; box-sizing: border-box; border-radius: 999px; background: var(--ink); color: var(--onInk); font-size: 11px; line-height: 18px; text-align: center; }
  .rec { padding: 0 6px; color: var(--danger); font-weight: 650; }
  .line2 { overflow-wrap: anywhere; max-width: 320px; color: var(--quiet); }
  .controls { display: flex; flex-wrap: wrap; gap: 4px; }
  .controls:not(:empty) { margin-top: 6px; }
  .grip { cursor: grab; padding: 8px 3px; color: var(--quiet); user-select: none; touch-action: none; }
  button { font: inherit; font-weight: 600; padding: 3px 8px; border: 1px solid var(--rim); border-radius: 999px; box-shadow: 0 0 0 1px #2029291f; background: var(--control); color: var(--ink); cursor: pointer; }
  button:hover { background: var(--hover); }
  button:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
  button.main { border-color: var(--ink); background: var(--ink); color: var(--onInk); }
  button.stop { color: var(--danger); }
  .product { display: inline-block; width: 16px; height: 16px; margin-right: 6px; vertical-align: -3px; }
  [hidden] { display: none !important; }
  @media (prefers-reduced-transparency: reduce) {
    .dock { --control: var(--solid); --hover: var(--solid); background: var(--solid); backdrop-filter: none; }
  }
  @media (forced-colors: active) {
    .dock { background: Canvas; backdrop-filter: none; color: CanvasText; border-color: CanvasText; }
    .line2, .grip, .rec { color: CanvasText; }
    .mark { border: 1px solid CanvasText; background: Canvas; color: CanvasText; }
    button, button.stop, button:hover { border-color: ButtonText; background: ButtonFace; color: ButtonText; }
    button.main, button.main:hover { forced-color-adjust: none; border-color: Highlight; background: Highlight; color: HighlightText; }
    button:focus-visible { outline-color: Highlight; }
  }
`;
