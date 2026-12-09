import { Platform } from "nitro-ui-core";

import { loadOrCreateDeviceId } from "../../connection/backgroundActivity.ts";
import { t3Platform } from "../../platform/native.ts";
import {
  parseUnifiedPushStateJson,
  UNIFIED_PUSH_USER_ID,
  type UnifiedPushState,
} from "./unifiedPush.logic.ts";

let cachedBuildFlag: boolean | null = null;

export function isUnifiedPushBuild(): boolean {
  if (Platform.OS !== "android") return false;
  if (cachedBuildFlag !== null) return cachedBuildFlag;
  try {
    cachedBuildFlag = t3Platform().isUnifiedPushBuild();
  } catch {
    cachedBuildFlag = false;
  }
  return cachedBuildFlag;
}

function appUrlScheme(bundleId: string): string {
  return bundleId.endsWith(".dev") ? "t3nitro-dev" : "t3nitro";
}

let snapshot: UnifiedPushState | null = null;
const listeners = new Set<() => void>();

function refresh(): void {
  try {
    snapshot = parseUnifiedPushStateJson(t3Platform().getUnifiedPushStateJson());
  } catch {
    snapshot = null;
  }
  for (const listener of listeners) listener();
}

export function subscribeUnifiedPushState(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    try {
      t3Platform().setUnifiedPushStateListener(refresh);
    } catch {
      // Non-fatal in headless test environments.
    }
    refresh();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      try {
        t3Platform().setUnifiedPushStateListener(undefined);
      } catch {
        // Non-fatal in headless test environments.
      }
    }
  };
}

export function getUnifiedPushState(): UnifiedPushState | null {
  return snapshot;
}

export function enableUnifiedPush(): "registering" | "picking" | "none" {
  if (Platform.OS !== "android") return "none";
  const deviceId = loadOrCreateDeviceId();
  const build = t3Platform().getAppBuild();
  t3Platform().configureAndroidAgentNotifications(
    deviceId,
    UNIFIED_PUSH_USER_ID,
    appUrlScheme(build.bundleId),
    true,
  );
  const result = t3Platform().enableUnifiedPush();
  refresh();
  if (result === "registering" || result === "picking") return result;
  return "none";
}

export function disableUnifiedPush(): void {
  if (Platform.OS !== "android") return;
  t3Platform().disableUnifiedPush();
  t3Platform().clearAndroidAgentNotifications();
  refresh();
}
