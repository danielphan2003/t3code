import { describe, expect, it } from "vite-plus/test";

import {
  parseUnifiedPushStateJson,
  type UnifiedPushState,
  unifiedPushRegistration,
  unifiedPushStatus,
} from "./unifiedPush.logic.ts";

const base: UnifiedPushState = {
  available: true,
  distributor: "ntfy",
  enabled: true,
  endpoint: "https://ntfy.sh/up123",
  keys: { p256dh: "pub", auth: "sec" },
  failure: null,
  lastMessageAt: null,
  deviceId: "device-1",
};

describe("unifiedPush.logic", () => {
  it("reports status transitions from native state", () => {
    expect(unifiedPushStatus({ ...base, enabled: false, available: true })).toBe("off");
    expect(unifiedPushStatus({ ...base, enabled: false, available: false })).toBe("no-distributor");
    expect(unifiedPushStatus({ ...base, failure: "DISALLOWED" })).toBe("failed");
    expect(unifiedPushStatus({ ...base, endpoint: null })).toBe("waiting");
    expect(unifiedPushStatus(base)).toBe("ready");
  });

  it("produces registration payload only when enabled with endpoint and deviceId", () => {
    expect(unifiedPushRegistration(base)).toEqual({
      deviceId: "device-1",
      endpoint: "https://ntfy.sh/up123",
      keys: { p256dh: "pub", auth: "sec" },
    });
    expect(unifiedPushRegistration({ ...base, keys: null })).toEqual({
      deviceId: "device-1",
      endpoint: "https://ntfy.sh/up123",
    });
    expect(unifiedPushRegistration({ ...base, endpoint: null })).toBeNull();
    expect(unifiedPushRegistration({ ...base, deviceId: null })).toBeNull();
    expect(unifiedPushRegistration({ ...base, enabled: false })).toBeNull();
  });

  it("parses JSON state returned by T3Platform", () => {
    expect(parseUnifiedPushStateJson("")).toBeNull();
    expect(parseUnifiedPushStateJson("{bad")).toBeNull();
    expect(parseUnifiedPushStateJson(JSON.stringify(base))).toEqual(base);
  });
});
