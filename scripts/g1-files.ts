export const g1UnitFiles = new Map([
  ['tests/unit/control.test.ts', 'shared/control.ts'],
  ['tests/unit/executor.test.ts', 'shared/executor.ts'],
  ['tests/unit/broker.test.ts', 'broker/broker.ts'],
  ['tests/unit/broker-client.test.ts', 'mcp/broker-client.ts'],
  ['tests/unit/cdp-scope.test.ts', 'extension/src/background/cdp-policy.ts'],
  ['tests/unit/policy-keys-snapshot.test.ts', 'extension/src/background/cdp-policy.ts'],
]);

export const g1E2eFiles = new Set([
  'tests/e2e/isolation.test.ts',
  'tests/e2e/cdp-scope.test.ts',
  'tests/e2e/close-space.test.ts',
  'tests/e2e/foreign-extension.test.ts',
  'tests/e2e/local-files.test.ts',
]);

export const harnessSmokeFile = 'tests/e2e/harness-smoke.test.ts';
