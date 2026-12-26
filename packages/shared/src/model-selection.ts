import { z } from "zod";

/** 用户对后续模型执行的完整选择；不表达已经创建的 Active Model。 */
export const modelSelectionSchema = z
  .object({
    providerId: z.string().trim().min(1),
    modelId: z.string().trim().min(1),
    options: z
      .object({
        reasoningLevel: z.string().trim().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type ModelSelection = z.infer<typeof modelSelectionSchema>;

/**
 * 按功能绑定模型的 FeatureId（规格：docs/specs/per-feature-model-binding.md）。
 * 存储层按此白名单拒绝未知功能键；新增功能时先扩 spec 再加枚举值。
 */
export const MODEL_FEATURE_IDS = [
  "git-commit-message",
  "agent-prompt-draft",
  "app-control-session",
] as const;

export type ModelFeatureId = (typeof MODEL_FEATURE_IDS)[number];

export const modelFeatureIdSchema = z.enum(MODEL_FEATURE_IDS);

/**
 * provider_config.json 的 featureModelSelections 整体校验；键即功能白名单。
 * 绑定是稀疏的：用 partialRecord，未绑定的功能不出键（z.record(z.enum(...)) 在 zod v4
 * 会要求枚举键全部在场，稀疏文件会被整体拒绝）。
 */
export const featureModelSelectionsSchema = z.partialRecord(
  modelFeatureIdSchema,
  modelSelectionSchema,
);

/** 功能 → 绑定的模型；绑定是稀疏的，未绑定的功能不出键。 */
export type FeatureModelSelections = Readonly<Partial<Record<ModelFeatureId, ModelSelection>>>;

/** 冻结空表；纯 Facade 无文件访问时的 featureSelections 占位。 */
export const EMPTY_FEATURE_SELECTIONS: FeatureModelSelections = Object.freeze({});

/** 公共解析结果。页面可以展示不完整选择，执行入口必须同时检查 selectionIssue。 */
export interface EffectiveModelSelectionResult {
  readonly effectiveSelection: ModelSelection | null;
  readonly selectionIssue?:
    | "selection-missing"
    | "account-connection-unavailable"
    | "provider-not-found"
    | "model-not-found"
    | "reasoning-level-missing"
    | "reasoning-level-not-supported";
}

/** 解析时由调用方显式声明的意图；不声明时「缺档位不补」的规则不变。 */
export interface EffectiveModelSelectionResolveOptions {
  /**
   * 这个模型是系统替用户选的（如内置子智能体的默认模型规则），没有用户档位可沿用：
   * 按「用户主动选模型」的同一规则补该模型的档位。用户已保存的显式选择缺档位时不要传。
   */
  readonly completeMissingReasoningLevel?: boolean;
}

/** 宿主注入给 Agent 的解析能力：把一份 Selection 解析成当前 Registry 下可执行的 Selection。 */
export type EffectiveModelSelectionResolver = (
  selection: ModelSelection,
  options?: EffectiveModelSelectionResolveOptions,
) => EffectiveModelSelectionResult;

export const ZCODE_MODEL_REASONING_SEPARATOR = "$";

/** UI Picker/legacy CLI 的展示值；不是可逆的 ModelSelection 序列化格式。 */
export function formatModelPickerValue(selection: ModelSelection | undefined): string {
  // 只在显示边界把未绑定表示为空；实际执行仍校验完整 ModelSelection。
  if (!selection) return "";
  const base = `${selection.providerId}/${selection.modelId}`;
  const reasoningLevel = selection.options?.reasoningLevel;
  return reasoningLevel ? `${base}${ZCODE_MODEL_REASONING_SEPARATOR}${reasoningLevel}` : base;
}

/** 只解析 Picker/legacy 字符串边界；领域状态与协议必须直接保存 ModelSelection。 */
export function parseModelPickerValue(value: string): ModelSelection {
  const normalized = value.trim();
  const providerSeparatorIndex = normalized.indexOf("/");
  if (providerSeparatorIndex <= 0) {
    throw new Error(`模型选择缺少 Provider: ${normalized}`);
  }
  const providerId = normalized.slice(0, providerSeparatorIndex);
  const rawModelId = normalized.slice(providerSeparatorIndex + 1);
  const reasoningSeparatorIndex = rawModelId.indexOf(ZCODE_MODEL_REASONING_SEPARATOR);
  if (reasoningSeparatorIndex <= 0 || reasoningSeparatorIndex >= rawModelId.length - 1) {
    return modelSelectionSchema.parse({ providerId, modelId: rawModelId });
  }
  return modelSelectionSchema.parse({
    providerId,
    modelId: rawModelId.slice(0, reasoningSeparatorIndex),
    options: { reasoningLevel: rawModelId.slice(reasoningSeparatorIndex + 1) },
  });
}
