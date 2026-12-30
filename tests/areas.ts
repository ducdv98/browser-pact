/**
 * The test files of each area that the Technical specification lists under "Unit tests" and "End-to-end tests".
 * tests/unit/tested-areas.test.ts compares both lists and all test files with this map.
 *
 * A file stands under an area only if its tests would fail when what the specification says about that area
 * stopped being true. It can stand under several. One file per line, so that branches rarely conflict here.
 */
export const unitAreas: Record<string, readonly string[]> = {
  'Control transitions': ['control'],
  Executor: ['executor'],
  Broker: ['broker'],
  'Broker client': [
    'broker-client',
    'firefox-approval',
  ],
  'Firefox Session holder': [
    'firefox-approval',
    'firefox-broker',
    'firefox-downloads',
    'firefox-driver',
    'firefox-forwarding',
    'firefox-holder',
    'firefox-leases',
    'firefox-lost',
    'firefox-navigate-step',
    'firefox-observe',
    'firefox-read',
    'firefox-script-halt',
    'firefox-console-script',
    'firefox-sign-in',
    'start-firefox',
  ],
  'Browser driver': [
    'browser-driver-boundary',
    'firefox-drag',
    'firefox-input',
    'firefox-input-gate',
    'firefox-navigation',
    'firefox-settings',
  ],
  'Extension builds': [
    'extension-build',
    'extension-platform',
    'overlay-cover',
    'overlay-gate',
    'shortcut',
  ],
  'CDP policy': [
    'cdp-protocol-diff',
    'cdp-scope',
    'policy-keys-snapshot',
  ],
  'Path guard': [
    'evaluation-file',
    'path-guard',
  ],
  Redaction: ['credential-mask'],
  Snapshot: ['snapshot'],
  'Selector errors': ['selector-errors'],
  Receipts: ['receipt'],
  'Reply limit': ['reply-limit'],
  'Give-back notes': [
    'element-pointer',
    'give-back-note',
    'report-tool',
  ],
  Reports: [
    'report',
    'report-tool',
  ],
  Recorder: ['recorder'],
  '`browser_run` sandbox': ['run-sandbox'],
  'Page watcher': ['page-watch'],
  'Input deadline': ['input-deadline'],
  'Native input gate': ['native-gate'],
  'Frame input routing': ['frame-input-routing'],
  'Drag paths': ['drag-paths'],
  'Focus checks': ['focus'],
  'Keys and emulation': [
    'emulation',
    'keys',
  ],
  'Tab authority': [
    'background-authority',
    'phase-three-regressions',
  ],
  'Space recovery': [
    'background-authority',
    'phase-three-regressions',
    'recovery-checkpoint',
    'recovery-expiry',
    'recovery-reclaim',
    'space-recovery',
  ],
  'Dock, Overview and badge': [
    'agent-field-math',
    'badge',
    'dock',
    'dock-style',
    'dock-panel-hint',
    'firefox-capture',
    'overview-cards',
    'phase-three-regressions',
  ],
  Updater: [
    'prepare',
    'update-download',
    'update-switch',
    'update-trust-root',
    'update-verify',
    'updater',
  ],
  'Tarball reading': ['tar'],
  Install: [
    'firefox-install',
    'firefox-release',
    'firefox-sign-in',
    'install',
  ],
  Doctor: [
    'firefox-doctor',
    'install-doctor',
  ],
  'Identity and isolated profile': [
    'identity',
    'isolated-chrome',
  ],
  'Focus guard': [
    'focus-guard',
    'gnome-setting', // The script for the Person's real session.
  ],
  'Release workflow': [
    'firefox-release',
    'release-workflow',
  ],
  'Version equality': ['release-workflow'],
  'MCP log': ['call-log'],
  'Tool schemas': ['check-tool-schemas'],
  'Demo shop': ['demo-shop'],
  Benchmarks: [
    'agent-benchmark',
    'benchmark',
  ],
  Documents: [
    'documents',
    'tested-areas',
  ],
  'Product site': ['site'],
  'Test tools': [
    'check-g0',
    'check-g6',
    'demo-video',
    'e2e-ci',
    'e2e-shard',
    'manual-script',
  ],
};

export const e2eAreas: Record<string, readonly string[]> = {
  Acceptance: ['acceptance'],
  'Spaces and control': [
    'close-space',
    'isolation',
    'pause',
    'spaces-create',
    'take-over',
  ],
  Input: [
    'dock-click',
    'dock-click-pointer',
    'dock-mouse',
    'human-input-race',
    'iframes', // Drags, touches and held buttons.
    'input-blocked',
    'input-deadline',
    'kept-page',
    'written-page',
    'navigate-input',
    'take-over', // Input that Chrome holds up.
  ],
  'Selectors and iframes': [
    'acceptance', // A ref from an older snapshot.
    'iframes',
  ],
  Results: [
    'reply-limit',
    'reply-sizes',
    'results',
  ],
  'Give-back notes': [
    'give-back-pointers',
    'panel',
  ],
  'CDP scope': [
    'cdp-scope',
    'isolated-profile',
  ],
  Files: [
    'files',
    'local-files',
  ],
  UI: [
    'agent-field',
    'close-space',
    'dock-persistence',
    'handoff-notice',
    'overview',
    'overview-theme',
    'panel',
    'phase-three-regressions',
  ],
  'Scripts, traces and debugger': [
    'run-stop',
    'trace-debug',
  ],
  'Reports and recordings': [
    'demo-video',
    'panel',
    'phase-four-connection-loss',
    'record',
    'record-first-frame',
    'record-start-restart',
    'report',
  ],
  Recovery: ['restore-spaces'],
  'Emulation and screenshots': [
    'emulation',
    'emulation-hidpi',
    'preview-capture',
    'screenshot-settle',
  ],
  Release: ['release-smoke'],
  Platform: [
    'foreign-extension',
    'gnome-session',
    'person-focus',
    'spaces-create', // On Wayland a new Space window takes the focus without the focus guard.
  ],
  'Product site': ['site'],
  'Test tools': [
    'agent-benchmark',
    'benchmark',
    'claude-session',
    'harness-smoke',
  ],
};
