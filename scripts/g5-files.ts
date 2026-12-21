/**
 * Phase 5 test interfaces. The test files and fixtures describe the input and result shapes.
 *
 * shared/version.ts exports VERSION. shared/tar.ts exports readTar(gzip), returning
 * file and directory entries by relative path.
 * scripts/build-release.ts exports buildRelease({ outputDir, tag }); scripts/verify-release.ts
 * exports verifyRelease({ tarball, bundle, tag, policy, verifyBundle }). The latter delegates
 * to broker/update-verify.ts, which accepts the same inputs and pins the production policy.
 * verifyBundle is the seam for verified Sigstore evidence; identity, subject and manifest
 * checks still run with the fake signer.
 * broker/install.ts exports runInstall(argv, context) and nativeHostDirectory(options).
 * broker/doctor.ts exports runDoctor(argv, context). The command wrappers are
 * scripts/install.mjs and scripts/doctor.mjs. The runners return { exitCode, stdout, stderr }.
 * broker/updater.ts exports createUpdater(options). The Broker owns and drives this updater
 * through startBroker(options) in broker/broker.ts, including the native extension messages.
 * broker/update-download.ts exports downloadReleaseAsset(url, kind, options).
 * broker/update-layout.ts exports acquireUpdateLock(home), returning an async release function.
 * broker/update-switch.ts exports recoverInterruptedSwitch(options) for the launcher and
 * runUpdateWatchdog(options) for the previous Broker's watchdog mode.
 * extension/src/background/update-prepare.ts exports createUpdatePreparation(options),
 * used at the extension's native-message and Space admission boundaries.
 * broker/focus-guard.ts exports createFocusGuard(options), using an injected command runner.
 * scripts/smoke-release.ts exports smokeRelease(options) and reports the actual Broker's
 * extension ready message. The workflow entry points are build-release.mjs, verify-release.mjs
 * and smoke-release.mjs, backed by their corresponding TypeScript modules.
 */

export const g5UnitFiles = new Map<string, readonly string[]>([
  ['tests/unit/install.test.ts', ['broker/install.ts', 'broker/update-layout.ts']],
  ['tests/unit/install-doctor.test.ts', ['broker/doctor.ts']],
  ['tests/unit/updater.test.ts', ['broker/updater.ts']],
  ['tests/unit/update-download.test.ts', ['broker/update-download.ts']],
  ['tests/unit/update-verify.test.ts', ['broker/update-verify.ts', 'scripts/verify-release.ts']],
  ['tests/unit/update-switch.test.ts', ['broker/updater.ts', 'broker/update-switch.ts']],
  ['tests/unit/update-trust-root.test.ts', ['broker/update-verify.ts']],
  ['tests/unit/tar.test.ts', ['shared/tar.ts']],
  ['tests/unit/prepare.test.ts', ['extension/src/background/update-prepare.ts']],
  ['tests/unit/release-workflow.test.ts', ['shared/version.ts', 'scripts/build-release.ts', 'shared/tar.ts']],
  ['tests/unit/focus-guard.test.ts', ['broker/focus-guard.ts']],
  ['tests/unit/isolated-chrome.test.ts', ['scripts/isolated-chrome.ts']],
]);

export const g5E2eModules = new Map<string, readonly string[]>([
  ['tests/e2e/release-smoke.test.ts', ['shared/version.ts', 'scripts/build-release.ts', 'scripts/smoke-release.ts']],
]);
export const g5E2eFiles = new Set(g5E2eModules.keys());
export const releaseWorkflowFile = '.github/workflows/release.yml';
