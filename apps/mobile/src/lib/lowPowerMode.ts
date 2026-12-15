import * as Battery from "expo-battery";
import { useSyncExternalStore } from "react";

import { subscribeAppActive } from "./appState";
import { createLowPowerModeStore } from "./lowPowerModeStore";

const defaultLowPowerModeStore = createLowPowerModeStore({
  addLowPowerModeListener: (listener) => Battery.addLowPowerModeListener(listener),
  isLowPowerModeEnabledAsync: () => Battery.isLowPowerModeEnabledAsync(),
  subscribeAppActive,
});

export const subscribeLowPowerMode = defaultLowPowerModeStore.subscribe;
export const readLowPowerModeEnabled = defaultLowPowerModeStore.read;

export function useLowPowerModeEnabled(): boolean {
  return useSyncExternalStore(subscribeLowPowerMode, readLowPowerModeEnabled);
}
