import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { createModelCapabilities } from "@t3tools/shared/model";

import {
  isAutomatedWakeupMessage,
  lowerBareGatewayThoughtLevel,
  lowerHighReasoningEffort,
} from "./reasoningEffortPolicy.ts";

const makeModel = (
  slug: string,
  reasoningOption?: {
    readonly id: string;
    readonly values: ReadonlyArray<string>;
    readonly currentValue?: string;
  },
): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: reasoningOption
    ? createModelCapabilities({
        optionDescriptors: [
          {
            id: reasoningOption.id,
            label: "Reasoning",
            type: "select",
            role: "reasoning",
            options: reasoningOption.values.map((id) => ({ id, label: id })),
            ...(reasoningOption.currentValue === undefined
              ? {}
              : { currentValue: reasoningOption.currentValue }),
          },
        ],
      })
    : createModelCapabilities({ optionDescriptors: [] }),
});

describe("reasoningEffortPolicy", () => {
  const antigravity = ProviderInstanceId.make("antigravity");
  const codex = ProviderInstanceId.make("codex");

  it("classifies notification and delegated completion messages as automated wakeups", () => {
    expect(
      isAutomatedWakeupMessage({ notification: { source: { kind: "background_task" } } }),
    ).toBe(true);
    expect(isAutomatedWakeupMessage({ delegatedCompletion: { parentRunId: "run:1" } })).toBe(true);
    expect(isAutomatedWakeupMessage({})).toBe(false);
  });

  it.each([
    ["thought_level", "high"],
    ["reasoningEffort", "xhigh"],
    ["effort", "max"],
    ["variant", "high"],
  ] as const)("lowers %s=%s to medium when medium is supported", (optionId, level) => {
    const models = [
      makeModel("model-a", { id: optionId, values: ["low", "medium", "high", "xhigh", "max"] }),
    ];
    expect(
      lowerHighReasoningEffort({
        modelSelection: {
          instanceId: codex,
          model: "model-a",
          options: [
            { id: optionId, value: level },
            { id: "fastMode", value: true },
          ],
        },
        models,
        includeImplicitDefault: false,
      }),
    ).toEqual({
      instanceId: codex,
      model: "model-a",
      options: [
        { id: "fastMode", value: true },
        { id: optionId, value: "medium" },
      ],
    });
  });

  it("leaves low and medium untouched and skips models without medium", () => {
    const models = [
      makeModel("with-medium", { id: "reasoningEffort", values: ["low", "medium", "high"] }),
      makeModel("no-medium", { id: "thought_level", values: ["high", "xhigh"] }),
    ];
    expect(
      lowerHighReasoningEffort({
        modelSelection: {
          instanceId: codex,
          model: "with-medium",
          options: [{ id: "reasoningEffort", value: "low" }],
        },
        models,
        includeImplicitDefault: true,
      }),
    ).toBeUndefined();
    expect(
      lowerHighReasoningEffort({
        modelSelection: {
          instanceId: codex,
          model: "with-medium",
          options: [{ id: "reasoningEffort", value: "medium" }],
        },
        models,
        includeImplicitDefault: true,
      }),
    ).toBeUndefined();
    expect(
      lowerHighReasoningEffort({
        modelSelection: {
          instanceId: antigravity,
          model: "no-medium",
          options: [{ id: "thought_level", value: "high" }],
        },
        models,
        includeImplicitDefault: true,
      }),
    ).toBeUndefined();
  });

  it("caps implicit high defaults only when includeImplicitDefault is true", () => {
    const models = [
      makeModel("model-a", {
        id: "thought_level",
        values: ["low", "medium", "high"],
        currentValue: "high",
      }),
    ];
    expect(
      lowerHighReasoningEffort({
        modelSelection: { instanceId: antigravity, model: "model-a" },
        models,
        includeImplicitDefault: false,
      }),
    ).toBeUndefined();
    expect(
      lowerHighReasoningEffort({
        modelSelection: { instanceId: antigravity, model: "model-a" },
        models,
        includeImplicitDefault: true,
      }),
    ).toEqual({
      instanceId: antigravity,
      model: "model-a",
      options: [{ id: "thought_level", value: "medium" }],
    });
  });

  it("respects a configured default higher or lower than medium", () => {
    const models = [
      makeModel("model-a", { id: "reasoningEffort", values: ["low", "medium", "high", "xhigh"] }),
    ];
    expect(
      lowerHighReasoningEffort({
        modelSelection: {
          instanceId: codex,
          model: "model-a",
          options: [{ id: "reasoningEffort", value: "xhigh" }],
        },
        models,
        includeImplicitDefault: false,
        defaultModelSelection: {
          instanceId: codex,
          model: "model-a",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      }),
    ).toBeUndefined();
    expect(
      lowerHighReasoningEffort({
        modelSelection: {
          instanceId: codex,
          model: "model-a",
          options: [{ id: "reasoningEffort", value: "xhigh" }],
        },
        models,
        includeImplicitDefault: false,
        defaultModelSelection: {
          instanceId: codex,
          model: "model-a",
          options: [{ id: "reasoningEffort", value: "low" }],
        },
      }),
    ).toEqual({
      instanceId: codex,
      model: "model-a",
      options: [{ id: "reasoningEffort", value: "low" }],
    });
  });

  it("steps Antigravity suffixed high/xhigh models down to medium when listed", () => {
    const models = [
      makeModel("gemini-4-neon-low"),
      makeModel("gemini-4-neon-medium"),
      makeModel("gemini-4-neon-high"),
      makeModel("gemini-4-neon-xhigh"),
      makeModel("gemini-only-high"),
    ];
    expect(
      lowerHighReasoningEffort({
        modelSelection: { instanceId: antigravity, model: "gemini-4-neon-xhigh" },
        models,
        includeImplicitDefault: false,
      }),
    ).toEqual({ instanceId: antigravity, model: "gemini-4-neon-medium" });
    expect(
      lowerHighReasoningEffort({
        modelSelection: { instanceId: antigravity, model: "gemini-only-high" },
        models,
        includeImplicitDefault: false,
      }),
    ).toBeUndefined();
    expect(
      lowerBareGatewayThoughtLevel(
        {
          instanceId: antigravity,
          model: "gemini-4-neon",
          options: [{ id: "thought_level", value: "high" }],
        },
        models,
      ),
    ).toEqual({
      instanceId: antigravity,
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "medium" }],
    });
  });
});
