import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProviderModel } from "@t3tools/contracts/server";

const HIGH_REASONING_EFFORTS = new Set(["high", "xhigh", "max"]);
const SUFFIXED_HIGH_MODEL = /^(?<stem>.+)-(?<level>high|xhigh|max)$/;
const SUFFIXED_REASONING_MODEL = /^(?<stem>.+)-(?:low|medium|high|xhigh|max)$/;
const DEFAULT_BASELINE_EFFORT = "medium";

export function isAutomatedWakeupMessage(message: {
  readonly notification?: unknown;
  readonly delegatedCompletion?: unknown;
}): boolean {
  return message.notification !== undefined || message.delegatedCompletion !== undefined;
}

function reasoningDescriptorOf(model: ServerProviderModel | undefined) {
  return model?.capabilities?.optionDescriptors?.find(
    (descriptor) => descriptor.type === "select" && descriptor.role === "reasoning",
  );
}

function modelFamilyStem(slug: string): string {
  return SUFFIXED_REASONING_MODEL.exec(slug)?.groups?.stem ?? slug;
}

function configuredDefaultEffort(input: {
  readonly modelSelection: ModelSelection;
  readonly defaultModelSelection: ModelSelection | null | undefined;
  readonly descriptorId: string | undefined;
}): string | undefined {
  const configured = input.defaultModelSelection;
  if (configured == null || configured.instanceId !== input.modelSelection.instanceId) {
    return undefined;
  }
  if (input.descriptorId !== undefined) {
    if (configured.model !== input.modelSelection.model) return undefined;
    const option = configured.options?.find((entry) => entry.id === input.descriptorId);
    return typeof option?.value === "string" ? option.value : undefined;
  }
  if (modelFamilyStem(configured.model) !== modelFamilyStem(input.modelSelection.model)) {
    return undefined;
  }
  return (
    SUFFIXED_HIGH_MODEL.exec(configured.model)?.groups?.level ??
    (configured.model.endsWith("-medium")
      ? "medium"
      : configured.model.endsWith("-low")
        ? "low"
        : undefined)
  );
}

/**
 * Lowers high/xhigh/max reasoning effort to medium (or a lower configured default when decaying
 * after a user turn). Returns undefined when no change applies.
 */
export function lowerHighReasoningEffort(input: {
  readonly modelSelection: ModelSelection;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly includeImplicitDefault: boolean;
  readonly defaultModelSelection?: ModelSelection | null | undefined;
}): ModelSelection | undefined {
  const { modelSelection, models, includeImplicitDefault, defaultModelSelection } = input;
  const model = models.find((candidate) => candidate.slug === modelSelection.model);
  const descriptor = reasoningDescriptorOf(model);
  if (descriptor !== undefined && descriptor.type === "select") {
    const explicit = modelSelection.options?.find((entry) => entry.id === descriptor.id);
    const current =
      typeof explicit?.value === "string"
        ? explicit.value
        : includeImplicitDefault
          ? descriptor.currentValue
          : undefined;
    if (current === undefined || !HIGH_REASONING_EFFORTS.has(current)) return undefined;
    const defaultEffort = configuredDefaultEffort({
      modelSelection,
      defaultModelSelection,
      descriptorId: descriptor.id,
    });
    if (defaultEffort !== undefined && HIGH_REASONING_EFFORTS.has(defaultEffort)) {
      return undefined;
    }
    const target =
      defaultEffort === "low" && descriptor.options.some((option) => option.id === "low")
        ? "low"
        : DEFAULT_BASELINE_EFFORT;
    if (!descriptor.options.some((option) => option.id === target)) return undefined;
    const remainingOptions = (modelSelection.options ?? []).filter(
      (entry) => entry.id !== descriptor.id,
    );
    return {
      ...modelSelection,
      options: [...remainingOptions, { id: descriptor.id, value: target }],
    };
  }

  const suffixed = SUFFIXED_HIGH_MODEL.exec(modelSelection.model);
  const stem = suffixed?.groups?.stem;
  if (stem === undefined) return undefined;
  const defaultEffort = configuredDefaultEffort({
    modelSelection,
    defaultModelSelection,
    descriptorId: undefined,
  });
  if (defaultEffort !== undefined && HIGH_REASONING_EFFORTS.has(defaultEffort)) {
    return undefined;
  }
  const target =
    defaultEffort === "low" && models.some((candidate) => candidate.slug === `${stem}-low`)
      ? "low"
      : DEFAULT_BASELINE_EFFORT;
  const targetModel = `${stem}-${target}`;
  if (!models.some((candidate) => candidate.slug === targetModel)) return undefined;
  return { ...modelSelection, model: targetModel };
}

export function lowerBareGatewayThoughtLevel(
  modelSelection: ModelSelection,
  models: ReadonlyArray<ServerProviderModel>,
  defaultModelSelection?: ModelSelection | null | undefined,
): ModelSelection | undefined {
  const thoughtLevel = modelSelection.options?.find((entry) => entry.id === "thought_level");
  if (typeof thoughtLevel?.value !== "string" || !HIGH_REASONING_EFFORTS.has(thoughtLevel.value)) {
    return undefined;
  }
  const defaultEffort = configuredDefaultEffort({
    modelSelection,
    defaultModelSelection,
    descriptorId: "thought_level",
  });
  if (defaultEffort !== undefined && HIGH_REASONING_EFFORTS.has(defaultEffort)) {
    return undefined;
  }
  const target =
    defaultEffort === "low" &&
    models.some((candidate) => candidate.slug === `${modelSelection.model}-low`)
      ? "low"
      : DEFAULT_BASELINE_EFFORT;
  if (!models.some((candidate) => candidate.slug === `${modelSelection.model}-${target}`)) {
    return undefined;
  }
  const remainingOptions = (modelSelection.options ?? []).filter(
    (entry) => entry.id !== "thought_level",
  );
  return {
    ...modelSelection,
    options: [...remainingOptions, { id: "thought_level", value: target }],
  };
}
