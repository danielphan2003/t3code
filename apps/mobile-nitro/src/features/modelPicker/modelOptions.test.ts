import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  buildModelOptions,
  formatModelRowSubtitle,
  groupByProvider,
  shouldShowModelSlug,
} from "./modelOptions.ts";

const makeConfig = (hiddenModels: ReadonlyArray<string>) =>
  ({
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        models: ["a", "b", "c"].map((slug) => ({ slug, name: slug, isCustom: false })),
      },
    ],
    settings: {
      providerInstances: {},
      projectSettingsOverrides: {},
      providerModelPreferences: { codex: { hiddenModels, modelOrder: [] } },
    },
  }) as unknown as ServerConfig;

const select = (model: string) => ({ instanceId: "codex", model }) as ModelSelection;
const keys = (options: ReturnType<typeof buildModelOptions>) => options.map((o) => o.key);

describe("buildModelOptions", () => {
  it("reuses one list across visible selections", () => {
    const config = makeConfig(["c"]);
    const first = buildModelOptions(config, select("a"), null);
    expect(buildModelOptions(config, select("b"), null)).toBe(first);
    expect(keys(first)).toEqual(["codex:a", "codex:b"]);
  });

  it("keeps a selected hidden model listed", () => {
    const config = makeConfig(["c"]);
    buildModelOptions(config, select("a"), null);
    expect(keys(buildModelOptions(config, select("c"), null))).toEqual([
      "codex:a",
      "codex:b",
      "codex:c",
    ]);
    expect(keys(buildModelOptions(config, select("b"), null))).toEqual(["codex:a", "codex:b"]);
  });

  it("preserves official ACP provider icon URLs on options and groups", () => {
    const iconUrl = "https://cdn.agentclientprotocol.com/registry/v1/latest/devin.svg";
    const config = {
      providers: [
        {
          instanceId: "acpRegistry_devin",
          driver: "acpRegistry",
          displayName: "Devin",
          iconUrl,
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [{ slug: "swe-2-flash", name: "SWE-2 Flash", isCustom: false }],
        },
        {
          instanceId: "codex",
          driver: "codex",
          displayName: "Codex",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [{ slug: "gpt", name: "GPT", isCustom: false }],
        },
      ],
      settings: {
        providerInstances: {
          acpRegistry_devin: { enabled: true, driver: "acpRegistry" },
        },
        projectSettingsOverrides: {},
        providerModelPreferences: {},
      },
    } as unknown as ServerConfig;

    const options = buildModelOptions(config, null, null);
    expect(options.map((o) => [o.providerKey, o.providerIconUrl])).toEqual([
      ["acpRegistry_devin", iconUrl],
      ["codex", null],
    ]);

    const groups = groupByProvider(options);
    expect(groups.map((g) => [g.providerKey, g.providerIconUrl])).toEqual([
      ["acpRegistry_devin", iconUrl],
      ["codex", null],
    ]);
  });

  it("preserves subProvider and formats disambiguating subtitles", () => {
    const config = {
      providers: [
        {
          instanceId: "opencode",
          driver: "opencode",
          displayName: "OpenCode",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [
            {
              slug: "fireworks/deepseek-v3p1",
              name: "DeepSeek V3.1",
              subProvider: "fireworks",
              isCustom: false,
            },
            {
              slug: "accounts/vercel/deepseek-v3p1",
              name: "DeepSeek V3.1",
              subProvider: "Vercel AI",
              isCustom: false,
            },
            {
              slug: "gpt-5.3-codex",
              name: "GPT-5.3-Codex",
              isCustom: false,
            },
          ],
        },
      ],
      settings: {
        providerInstances: {
          opencode: { enabled: true, driver: "opencode" },
        },
        projectSettingsOverrides: {},
        providerModelPreferences: {},
      },
    } as unknown as ServerConfig;

    const [fireworks, vercel, codex] = buildModelOptions(config, null, null);
    expect(fireworks?.subProvider).toBe("fireworks");
    expect(vercel?.subProvider).toBe("Vercel AI");
    expect(codex?.subProvider).toBeUndefined();

    expect(shouldShowModelSlug(fireworks!, new Set(), false)).toBe(true);
    expect(shouldShowModelSlug(codex!, new Set(), false)).toBe(false);
    expect(shouldShowModelSlug(codex!, new Set(["gpt-5.3-codex"]), false)).toBe(true);
    expect(shouldShowModelSlug(codex!, new Set(), true)).toBe(true);

    expect(formatModelRowSubtitle(fireworks!, { showProvider: false, showSlug: true })).toBe(
      "fireworks/deepseek-v3p1",
    );
    expect(formatModelRowSubtitle(fireworks!, { showProvider: true, showSlug: true })).toBe(
      "OpenCode · fireworks/deepseek-v3p1",
    );
    expect(formatModelRowSubtitle(vercel!, { showProvider: false, showSlug: true })).toBe(
      "Vercel AI · accounts/vercel/deepseek-v3p1",
    );
    expect(formatModelRowSubtitle(codex!, { showProvider: false, showSlug: false })).toBe("");
  });
});
