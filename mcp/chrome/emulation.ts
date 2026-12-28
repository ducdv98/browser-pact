import type { JsonObject } from '../../shared/protocol.ts';
import type { Emulation } from '../emulation-settings.ts';

export interface EmulationCommand { method: string; params: JsonObject }

/** `refused` is a change that Chrome took only in part: a size that it set and `state` does not have is taken back. */
export function emulationCommands(state: Emulation | undefined, refused?: Emulation): EmulationCommand[] {
  if (!state) {
    return [
      { method: 'Emulation.clearDeviceMetricsOverride', params: {} },
      { method: 'Emulation.setUserAgentOverride', params: { userAgent: '' } },
      { method: 'Emulation.setTouchEmulationEnabled', params: { enabled: false } },
      { method: 'Emulation.setEmulatedMedia', params: { features: [] } },
      { method: 'Emulation.setScrollbarsHidden', params: { hidden: false } },
      { method: 'Network.emulateNetworkConditions', params: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 } },
    ];
  }
  const commands: EmulationCommand[] = [];
  if (state.width !== undefined && state.height !== undefined) {
    commands.push({
      method: 'Emulation.setDeviceMetricsOverride',
      params: { width: state.width, height: state.height, deviceScaleFactor: state.deviceScaleFactor ?? 0, mobile: state.mobile ?? false },
    });
  } else if (state.deviceScaleFactor !== undefined) {
    commands.push({ method: 'Emulation.setDeviceMetricsOverride', params: { width: 0, height: 0, deviceScaleFactor: state.deviceScaleFactor, mobile: state.mobile ?? false } });
  } else if (refused) {
    commands.push({ method: 'Emulation.clearDeviceMetricsOverride', params: {} });
  }
  // A device-sized view uses overlay scrollbars, so the page sees exactly the emulated width.
  commands.push({ method: 'Emulation.setScrollbarsHidden', params: { hidden: state.width !== undefined } });
  commands.push({ method: 'Emulation.setUserAgentOverride', params: { userAgent: state.userAgent ?? '' } });
  commands.push({ method: 'Emulation.setTouchEmulationEnabled', params: { enabled: state.touch ?? false, ...(state.touch ? { maxTouchPoints: 5 } : {}) } });
  commands.push({ method: 'Emulation.setEmulatedMedia', params: { features: state.colorScheme ? [{ name: 'prefers-color-scheme', value: state.colorScheme }] : [] } });
  commands.push({ method: 'Network.emulateNetworkConditions', params: { offline: state.offline ?? false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 } });
  return commands;
}
