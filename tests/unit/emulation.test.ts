import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emulationCommands, matchRule, mergeEmulation } from '../../mcp/emulation.ts';

test('a device preset sets the view and explicit options override it', () => {
  const phone = mergeEmulation(undefined, { device: 'iPhone 15', colorScheme: 'dark' });
  assert.deepEqual([phone.width, phone.height, phone.deviceScaleFactor, phone.touch], [393, 852, 3, true]);
  assert.match(phone.userAgent ?? '', /iPhone/);
  const desktop = mergeEmulation(phone, { device: 'Desktop 1440' });
  assert.equal(desktop.userAgent, undefined);
  assert.equal(mergeEmulation(phone, { touch: false }).touch, false);
  assert.throws(() => mergeEmulation(undefined, { device: 'Nokia' }), /Unknown device/);
});

test('width and height without touch take touch from mobile', () => {
  assert.equal(mergeEmulation(undefined, { width: 300, height: 400, mobile: true }).touch, true);
});

test('no emulation resets every override and rules match URL globs', () => {
  assert.ok(emulationCommands(undefined).some(({ method }) => method === 'Emulation.clearDeviceMetricsOverride'));
  const rule = { id: 'rule-1', urlPattern: '*/order-api?*' };
  assert.equal(matchRule([rule], 'http://shop.example/order-api?source=frame'), rule);
  assert.equal(matchRule([rule], 'http://shop.example/other'), undefined);
});
