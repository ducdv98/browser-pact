export const g3UnitFiles = new Map([
  ['tests/unit/space-recovery.test.ts', 'extension/src/background/recovery.ts'],
  ['tests/unit/recovery-checkpoint.test.ts', 'extension/src/background/checkpoint-model.ts'],
  ['tests/unit/recovery-reclaim.test.ts', 'shared/reclaim.ts'],
  ['tests/unit/recovery-expiry.test.ts', 'extension/src/background/dormant.ts'],
  ['tests/unit/overview-cards.test.ts', 'extension/src/overview/cards.ts'],
  ['tests/unit/badge.test.ts', 'extension/src/background/badge.ts'],
  ['tests/unit/dock.test.ts', 'extension/src/dock.ts'],
  ['tests/unit/agent-field-math.test.ts', 'extension/src/agent-field-math.ts'],
]);

export const g3E2eFiles = new Set([
  'tests/e2e/overview.test.ts',
  'tests/e2e/overview-theme.test.ts',
  'tests/e2e/dock-persistence.test.ts',
  'tests/e2e/agent-field.test.ts',
  'tests/e2e/handoff-notice.test.ts',
  'tests/e2e/restore-spaces.test.ts',
]);
