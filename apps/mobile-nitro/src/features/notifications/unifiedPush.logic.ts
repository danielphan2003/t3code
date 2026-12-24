import type { UnifiedPushRegistration } from "@t3tools/contracts/rpc";

export const UNIFIED_PUSH_USER_ID = "unifiedpush";

export interface UnifiedPushState {
  readonly available: boolean;
  readonly distributor: string | null;
  readonly enabled: boolean;
  readonly endpoint: string | null;
  readonly keys: { readonly p256dh: string; readonly auth: string } | null;
  readonly failure: string | null;
  readonly lastMessageAt: number | null;
  readonly deviceId: string | null;
}

export type UnifiedPushStatus = "off" | "no-distributor" | "failed" | "waiting" | "ready";

export function unifiedPushStatus(state: UnifiedPushState | null): UnifiedPushStatus {
  if (!state?.enabled) return state?.available === false ? "no-distributor" : "off";
  if (state.failure) return "failed";
  return state.endpoint ? "ready" : "waiting";
}

/** What each paired server needs to push here, once the distributor has issued an endpoint. */
export function unifiedPushRegistration(
  state: UnifiedPushState | null,
): UnifiedPushRegistration | null {
  if (!state?.enabled || !state.endpoint || !state.deviceId) return null;
  return {
    deviceId: state.deviceId,
    endpoint: state.endpoint,
    ...(state.keys ? { keys: state.keys } : {}),
  };
}

export function parseUnifiedPushStateJson(raw: string): UnifiedPushState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<UnifiedPushState>;
    if (typeof parsed !== "object" || parsed === null) return null;
    const keys =
      parsed.keys && typeof parsed.keys.p256dh === "string" && typeof parsed.keys.auth === "string"
        ? { p256dh: parsed.keys.p256dh, auth: parsed.keys.auth }
        : null;
    return {
      available: parsed.available === true,
      distributor: typeof parsed.distributor === "string" ? parsed.distributor : null,
      enabled: parsed.enabled === true,
      endpoint: typeof parsed.endpoint === "string" ? parsed.endpoint : null,
      keys,
      failure: typeof parsed.failure === "string" ? parsed.failure : null,
      lastMessageAt: typeof parsed.lastMessageAt === "number" ? parsed.lastMessageAt : null,
      deviceId: typeof parsed.deviceId === "string" ? parsed.deviceId : null,
    };
  } catch {
    return null;
  }
}
