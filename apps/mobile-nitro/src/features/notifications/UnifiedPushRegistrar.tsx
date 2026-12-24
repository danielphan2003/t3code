import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  environmentSessionGenerationAtom,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type UnifiedPushRegistration, WS_METHODS } from "@t3tools/contracts/rpc";
import { useEffect, useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { environmentCatalog } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  getUnifiedPushState,
  isUnifiedPushBuild,
  subscribeUnifiedPushState,
} from "./unifiedPush.ts";
import { unifiedPushRegistration } from "./unifiedPush.logic.ts";

const registerUnifiedPush = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "nitro:unifiedPushRegister",
  tag: WS_METHODS.unifiedPushRegister,
});

const unregisterUnifiedPush = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "nitro:unifiedPushUnregister",
  tag: WS_METHODS.unifiedPushUnregister,
});

/** Keeps every paired server told where to push this phone's agent notifications. */
export function UnifiedPushRegistrar() {
  if (!isUnifiedPushBuild()) return null;
  return <ConfiguredUnifiedPushRegistrar />;
}

function ConfiguredUnifiedPushRegistrar() {
  const state = useSyncExternalStore(subscribeUnifiedPushState, getUnifiedPushState, () => null);
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const registration = unifiedPushRegistration(state);
  if (!registration) return null;
  return [...catalog.entries.keys()].map((environmentId) => (
    <EnvironmentRegistration
      key={environmentId}
      environmentId={environmentId}
      registration={registration}
    />
  ));
}

function EnvironmentRegistration(props: {
  readonly environmentId: EnvironmentId;
  readonly registration: UnifiedPushRegistration;
}) {
  const session = useAtomValue(
    environmentSessionGenerationAtom(connectionAtomRuntime, props.environmentId),
  );
  const { environmentId } = props;
  const { deviceId, endpoint, keys } = props.registration;
  const p256dh = keys?.p256dh;
  const auth = keys?.auth;
  useEffect(() => {
    if (session === 0) return;
    void runAtomCommand(appAtomRegistry, registerUnifiedPush, {
      environmentId,
      input: { deviceId, endpoint, ...(p256dh && auth ? { keys: { p256dh, auth } } : {}) },
    });
  }, [environmentId, session, deviceId, endpoint, p256dh, auth]);
  return null;
}

/** Asks every paired server to stop pushing to this phone. Best effort. */
export async function unregisterUnifiedPushEverywhere(deviceId: string): Promise<void> {
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  await Promise.all(
    [...catalog.entries.keys()].map((environmentId) =>
      runAtomCommand(appAtomRegistry, unregisterUnifiedPush, {
        environmentId,
        input: { deviceId },
      }).catch(() => undefined),
    ),
  );
}
