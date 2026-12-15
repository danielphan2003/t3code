type Listener = () => void;

export interface LowPowerModeSource {
  readonly addLowPowerModeListener: (
    listener: (state: { readonly lowPowerMode: boolean }) => void,
  ) => { readonly remove: () => void };
  readonly isLowPowerModeEnabledAsync: () => Promise<boolean>;
  readonly subscribeAppActive: (listener: () => void) => () => void;
}

export function createLowPowerModeStore(source: LowPowerModeSource) {
  // Android Battery Saver or iOS Low Power Mode. Null until the native seed resolves; read as on,
  // like reduce motion, so decorative motion never starts on a device saving power.
  let lowPowerModeEnabled: boolean | null = null;
  const lowPowerModeListeners = new Set<Listener>();
  let lowPowerModeSubscription: { readonly remove: () => void } | null = null;

  function setLowPowerModeEnabled(next: boolean) {
    if (next === lowPowerModeEnabled) return;
    lowPowerModeEnabled = next;
    for (const listener of lowPowerModeListeners) listener();
  }

  function seed(subscription: { readonly remove: () => void }) {
    void source.isLowPowerModeEnabledAsync().then(
      (enabled) => {
        if (lowPowerModeSubscription === subscription) setLowPowerModeEnabled(enabled);
      },
      () => {
        if (lowPowerModeSubscription === subscription) setLowPowerModeEnabled(false);
      },
    );
  }

  function subscribe(onChange: Listener): () => void {
    lowPowerModeListeners.add(onChange);
    if (lowPowerModeSubscription === null) {
      const powerMode = source.addLowPowerModeListener(({ lowPowerMode }) =>
        setLowPowerModeEnabled(lowPowerMode),
      );
      // Android's power-saver receiver is unregistered while the app is in the background and
      // reports nothing on return, so a change made meanwhile is read again on activation.
      const activation = source.subscribeAppActive(() => seed(subscription));
      const subscription = {
        remove: () => {
          powerMode.remove();
          activation();
        },
      };
      lowPowerModeSubscription = subscription;
      seed(subscription);
    }
    return () => {
      lowPowerModeListeners.delete(onChange);
      if (lowPowerModeListeners.size === 0) {
        lowPowerModeSubscription?.remove();
        lowPowerModeSubscription = null;
        lowPowerModeEnabled = null;
      }
    };
  }

  function read(): boolean {
    return lowPowerModeEnabled ?? true;
  }

  return { subscribe, read };
}
