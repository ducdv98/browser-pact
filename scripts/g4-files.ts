export const g4UnitFiles = new Map([
  ['tests/unit/element-pointer.test.ts', 'extension/src/background/element-pointer.ts'],
  ['tests/unit/give-back-note.test.ts', 'mcp/give-back-note.ts'],
  ['tests/unit/run-sandbox.test.ts', 'mcp/run-sandbox.ts'],
  ['tests/unit/report.test.ts', 'mcp/report.ts'],
  ['tests/unit/recorder.test.ts', 'mcp/recorder.ts'],
  ['tests/unit/demo-shop.test.ts', 'demo/shop/server.ts'],
]);

export const g4E2eFiles = new Set([
  'tests/e2e/give-back-pointers.test.ts',
  'tests/e2e/run-stop.test.ts',
  'tests/e2e/report.test.ts',
  'tests/e2e/record.test.ts',
  'tests/e2e/record-start-restart.test.ts',
  'tests/e2e/panel.test.ts',
  'tests/e2e/phase-four-connection-loss.test.ts',
]);

export const ffmpegExportTest = 'exports a playable MP4 and GIF with ffmpeg';
export const ffmpegSkipReason = 'ffmpeg is not on PATH';
