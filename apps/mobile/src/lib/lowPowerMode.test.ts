import { describe, expect, it, vi } from "vite-plus/test";

import { createLowPowerModeStore } from "./lowPowerModeStore";

function makeFakeSource() {
  const listeners = new Set<(state: { readonly lowPowerMode: boolean }) => void>();
  const activeListeners = new Set<() => void>();
  const state = { enabled: false };
  const store = createLowPowerModeStore({
    addLowPowerModeListener: (listener) => {
      listeners.add(listener);
      return { remove: () => void listeners.delete(listener) };
    },
    isLowPowerModeEnabledAsync: () => Promise.resolve(state.enabled),
    subscribeAppActive: (listener) => {
      activeListeners.add(listener);
      return () => void activeListeners.delete(listener);
    },
  });
  return { state, listeners, activeListeners, store };
}

describe("low power mode store", () => {
  it("reads as on until seeded, then follows native changes", async () => {
    const { state, listeners, activeListeners, store } = makeFakeSource();
    state.enabled = false;
    const changes = vi.fn();
    const unsubscribe = store.subscribe(changes);
    expect(store.read()).toBe(true);
    await Promise.resolve();
    expect(store.read()).toBe(false);

    for (const listener of listeners) listener({ lowPowerMode: true });
    expect(store.read()).toBe(true);
    expect(changes).toHaveBeenCalledTimes(2);
    unsubscribe();
    expect(listeners.size).toBe(0);
    expect(activeListeners.size).toBe(0);
  });

  it("rereads a change made while backgrounded when the app returns", async () => {
    const { state, activeListeners, store } = makeFakeSource();
    state.enabled = false;
    const unsubscribe = store.subscribe(() => undefined);
    await Promise.resolve();
    expect(store.read()).toBe(false);

    // Android sends no power-saver event to a backgrounded app.
    state.enabled = true;
    for (const listener of activeListeners) listener();
    await Promise.resolve();
    expect(store.read()).toBe(true);
    unsubscribe();
  });
});
