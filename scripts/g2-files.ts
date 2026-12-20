export const g2UnitFiles = new Map([
  ['tests/unit/snapshot.test.ts', 'mcp/snapshot.ts'],
  ['tests/unit/selector-errors.test.ts', 'mcp/selector-errors.ts'],
  ['tests/unit/receipt.test.ts', 'mcp/receipt.ts'],
  ['tests/unit/input-deadline.test.ts', 'shared/input-deadline.ts'],
  ['tests/unit/frame-input-routing.test.ts', 'extension/src/background/frame-input-routing.ts'],
  ['tests/unit/drag-paths.test.ts', 'shared/drag-paths.ts'],
  ['tests/unit/focus.test.ts', 'shared/focus.ts'],
]);

export const g2E2eFiles = new Set([
  'tests/e2e/acceptance.test.ts',
  'tests/e2e/navigate-input.test.ts',
  'tests/e2e/human-input-race.test.ts',
  'tests/e2e/input-blocked.test.ts',
  'tests/e2e/input-deadline.test.ts',
  'tests/e2e/iframes.test.ts',
  'tests/e2e/results.test.ts',
  'tests/e2e/files.test.ts',
  'tests/e2e/emulation.test.ts',
  'tests/e2e/emulation-hidpi.test.ts',
  'tests/e2e/screenshot-settle.test.ts',
  'tests/e2e/preview-capture.test.ts',
]);
