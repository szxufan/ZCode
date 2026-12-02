import { READ_DEFAULT_MAX_LINES, type ToolResultBudget } from "@zcode/contracts";
import {
  DEFAULT_ZCODE_MODEL_CONTEXT_BUDGET_STRATEGY as DEFAULT_BUDGET_STRATEGY,
  resolveContextBudgetIntensity,
  resolveContextBudgetMode,
  type ContextBudgetIntensity,
  type ContextBudgetMode,
} from "@zcode/shared";
import type { CompactModelMessage } from "./manual.js";
import { estimateMessageTokens, hasEnoughMessagesToCompact } from "./manual.js";
import type { LocalMicrocompactPolicyConfig } from "./microcompact.js";

export const DEFAULT_COMPACT_CONTEXT_WINDOW = 200_000;
// 正常请求默认输出已收敛到 32K，auto compact 必须预留同一目标；
// 否则请求预算和压缩窗口会继续按两套常量计算。
export const DEFAULT_AUTOCOMPACT_OUTPUT_RESERVE_TOKENS = 32_000;
export const PREFLIGHT_AUTOCOMPACT_OUTPUT_RESERVE_TOKENS = 21_000;
export const AUTOCOMPACT_OUTPUT_RESERVE_CONTEXT_WINDOW_RATIO = 0.08;
// 小窗口上 reserve 不能按 21K 或 8% 无限占用输入空间：32K 窗口配 21K reserve
// 会把阈值压到 0，导致每个 model step 都触发压缩。
export const AUTOCOMPACT_OUTPUT_RESERVE_MAX_WINDOW_RATIO = 0.35;
export const AUTOCOMPACT_SMALL_WINDOW_MAX_EXCLUSIVE = 128_000;
export const AUTOCOMPACT_SMALL_WINDOW_BUFFER_RATIO = 0.1;
export const MIN_AUTOCOMPACT_BUFFER_TOKENS = 2_000;
export const AUTOCOMPACT_BUFFER_TOKENS = 13_000;
export const DEFAULT_AUTOCOMPACT_THRESHOLD_PERCENT = 100;
export const MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3;

export interface AutoCompactPolicyConfig {
  enabled?: boolean;
  contextWindow?: number;
  maxOutputTokens?: number;
  modelContextBudgetStrategy?: "legacy" | "preflight-v1";
  summaryReserveTokens?: number;
  bufferTokens?: number;
  thresholdPercentOverride?: number;
  maxConsecutiveFailures?: number;
  microcompact?: LocalMicrocompactPolicyConfig;
}

export type AutoCompactTokenSource = "estimate" | "provider_usage";

export interface AutoCompactTokenOverride {
  baseTokenCount?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  contextUsageTokenCount?: number;
  incrementalTokenCount?: number;
  outputTokens?: number;
  source: Extract<AutoCompactTokenSource, "provider_usage">;
  tokenCount: number;
}

export interface AutoCompactDecision {
  shouldCompact: boolean;
  tokenCount: number;
  tokenSource: AutoCompactTokenSource;
  estimatedTokenCount: number;
  providerCacheReadTokens?: number;
  providerCacheWriteTokens?: number;
  providerBaseTokenCount?: number;
  providerContextUsageTokenCount?: number;
  providerIncrementalTokenCount?: number;
  providerOutputTokens?: number;
  threshold: number;
  contextWindow: number;
  effectiveContextWindow: number;
  maxOutputTokens?: number;
  modelContextBudgetStrategy: "legacy" | "preflight-v1";
  outputReserveTokens: number;
  thresholdPercent: number;
  reason:
    | "disabled"
    | "not_enough_messages"
    | "circuit_breaker"
    | "below_threshold"
    | "above_threshold";
}

export function getEffectiveContextWindowSize(config: AutoCompactPolicyConfig = {}): number {
  const contextWindow = resolveContextWindow(config);
  // provider 的 context window 是 input + output 共享窗口；自动压缩只能让出输入侧，
  // 因此阈值分母必须先扣掉当前模型允许的 output token，而不是继续吃完整 contextWindow。
  const reserve = Math.min(getAutoCompactOutputReserveTokens(config), contextWindow);
  return Math.max(0, contextWindow - reserve);
}

export function getAutoCompactOutputReserveTokens(config: AutoCompactPolicyConfig = {}): number {
  const maxOutputTokens = positiveInt(config.maxOutputTokens);
  const contextWindow = resolveContextWindow(config);
  // 旧 legacy 分支为完整模型输出预留窗口，既过早压缩又要求远端选择；现在至少保留 21K。
  // 修复原因：reserve 曾固定 21K、摘要固定封顶 20K，1M 窗口模型在约 96 万输入时才压缩，
  // 推理和摘要挤在 20K 里常被 length 截断。摘要上限现在等于 reserve，所以大窗口按窗口
  // 比例加大 reserve；不超过 262.5K 的窗口仍是 21K。
  const windowReserve = Math.max(
    PREFLIGHT_AUTOCOMPACT_OUTPUT_RESERVE_TOKENS,
    Math.floor(contextWindow * AUTOCOMPACT_OUTPUT_RESERVE_CONTEXT_WINDOW_RATIO),
  );
  // 修复原因：小窗口上 21K floor 会吃穿输入预算。32K 窗口减 21K reserve 再减 13K buffer
  // 后阈值是 0，每个 model step 都会压缩并以熔断收场；最多只让 reserve 占窗口的 35%。
  const cappedReserve = Math.min(
    windowReserve,
    Math.max(1, Math.floor(contextWindow * AUTOCOMPACT_OUTPUT_RESERVE_MAX_WINDOW_RATIO)),
  );
  return Math.min(maxOutputTokens ?? DEFAULT_AUTOCOMPACT_OUTPUT_RESERVE_TOKENS, cappedReserve);
}

export function getAutoCompactBufferTokens(config: AutoCompactPolicyConfig = {}): number {
  const explicitBuffer = positiveInt(config.bufferTokens);
  if (explicitBuffer !== undefined) return explicitBuffer;
  const contextWindow = resolveContextWindow(config);
  // 13K 固定 buffer 是为大窗口设计的；64K 窗口上它和 21K reserve 一起把阈值压到 30K。
  // 小窗口按 10% 缩放，但不低于 2K，也不超过 13K。
  if (contextWindow < AUTOCOMPACT_SMALL_WINDOW_MAX_EXCLUSIVE) {
    return Math.min(
      AUTOCOMPACT_BUFFER_TOKENS,
      Math.max(
        MIN_AUTOCOMPACT_BUFFER_TOKENS,
        Math.floor(contextWindow * AUTOCOMPACT_SMALL_WINDOW_BUFFER_RATIO),
      ),
    );
  }
  return AUTOCOMPACT_BUFFER_TOKENS;
}

export function getAutoCompactThreshold(config: AutoCompactPolicyConfig = {}): number {
  const effectiveContextWindow = getEffectiveContextWindowSize(config);
  const buffer = getAutoCompactBufferTokens(config);
  return Math.max(0, effectiveContextWindow - buffer);
}

export function shouldAutoCompact(input: {
  messages: readonly CompactModelMessage[];
  config?: AutoCompactPolicyConfig;
  consecutiveFailures?: number;
  tokenOverride?: AutoCompactTokenOverride;
  /** 调用方按存储的条目判断历史是否够压缩；不传时按 messages 判断。 */
  hasEnoughHistory?: boolean;
}): AutoCompactDecision {
  const config = input.config ?? {};
  const contextWindow = resolveContextWindow(config);
  const effectiveContextWindow = getEffectiveContextWindowSize(config);
  const outputReserveTokens = Math.min(getAutoCompactOutputReserveTokens(config), contextWindow);
  const threshold = getAutoCompactThreshold(config);
  const thresholdPercent = DEFAULT_AUTOCOMPACT_THRESHOLD_PERCENT;
  const estimatedTokenCount = estimateMessageTokens(input.messages);
  const tokenCount = input.tokenOverride?.tokenCount ?? estimatedTokenCount;
  const tokenSource = input.tokenOverride?.source ?? "estimate";
  const common = {
    contextWindow,
    effectiveContextWindow,
    estimatedTokenCount,
    providerCacheReadTokens: input.tokenOverride?.cacheReadTokens,
    providerCacheWriteTokens: input.tokenOverride?.cacheWriteTokens,
    maxOutputTokens: positiveInt(config.maxOutputTokens),
    modelContextBudgetStrategy: DEFAULT_BUDGET_STRATEGY,
    outputReserveTokens,
    providerBaseTokenCount: input.tokenOverride?.baseTokenCount,
    providerContextUsageTokenCount: input.tokenOverride?.contextUsageTokenCount,
    providerIncrementalTokenCount: input.tokenOverride?.incrementalTokenCount,
    providerOutputTokens: input.tokenOverride?.outputTokens,
    threshold,
    thresholdPercent,
    tokenCount,
    tokenSource,
  } satisfies Omit<AutoCompactDecision, "reason" | "shouldCompact">;

  if (config.enabled === false) {
    return { ...common, shouldCompact: false, reason: "disabled" };
  }

  if (!(input.hasEnoughHistory ?? hasEnoughMessagesToCompact(input.messages))) {
    return {
      ...common,
      shouldCompact: false,
      reason: "not_enough_messages",
    };
  }

  const maxFailures =
    positiveInt(config.maxConsecutiveFailures) ?? MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES;
  if ((input.consecutiveFailures ?? 0) >= maxFailures) {
    return {
      ...common,
      shouldCompact: false,
      reason: "circuit_breaker",
    };
  }

  if (tokenCount < threshold) {
    return {
      ...common,
      shouldCompact: false,
      reason: "below_threshold",
    };
  }

  return { ...common, shouldCompact: true, reason: "above_threshold" };
}

function resolveContextWindow(config: AutoCompactPolicyConfig): number {
  return positiveInt(config.contextWindow) ?? DEFAULT_COMPACT_CONTEXT_WINDOW;
}

function positiveInt(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

export const DEFAULT_SKILL_METADATA_BUDGET = 20_000;

/**
 * 小窗口模型的所有上下文旋钮。
 *
 * 只由当前模型的 contextWindow / maxOutputTokens 推导，不缓存、不持久化；
 * compact policy、prompt builder、tool exposure 和 tool executor 共享同一个纯函数结果。
 */
export interface ContextBudgetProfile {
  mode: ContextBudgetMode;
  intensity?: ContextBudgetIntensity;
  contextWindow?: number;
  outputReserveTokens: number;
  bufferTokens: number;
  autoCompactThreshold: number;
  /** 模型可见的单次工具结果字节上限；standard 保持既有 100KB。 */
  toolResultMaxBytes: number;
  /** Read 未显式给 limit 时的默认行数；standard 保持既有 2000。 */
  readDefaultMaxLines: number;
  /** skills 列表字符预算；已取用户配置与档位值的较小者。 */
  skillsMetadataBudget: number;
  /** 仅 slim/balanced/aggressive 覆盖 microcompact 默认值；light/standard 不改变配置。 */
  microcompact?: {
    enabled?: boolean;
    keepRecentToolResults?: number;
  };
  postCompactFileRestore: {
    maxFiles: number;
    maxFileTokens: number;
    maxTotalTokens: number;
  };
  promptTrim: {
    dropDesktopContext: boolean;
    dropFinishingWork: boolean;
    dropMemoryNotes: boolean;
  };
  /** slim 下即使 ToolSearch 配置为 off 也升级为 local。 */
  autoDeferTools: boolean;
}

export const DEFAULT_TOOL_RESULT_MAX_BYTES = 100_000;
export const MIN_SLIM_TOOL_RESULT_MAX_BYTES = 8_192;
/** 单个工具结果最多占自动压缩阈值的 10%。 */
export const SLIM_TOOL_RESULT_THRESHOLD_RATIO = 0.1;
/** estimateMessageTokens 使用 3 字符/token；字节预算按同一比例反推。 */
export const ESTIMATED_BYTES_PER_TOKEN = 3;
export const ESTIMATED_READ_BYTES_PER_LINE = 32;
export const MIN_SLIM_READ_MAX_LINES = 200;

const SKILLS_METADATA_BUDGET_BY_INTENSITY: Record<ContextBudgetIntensity, number> = {
  aggressive: 4_000,
  balanced: 8_000,
  light: 12_000,
};

const MICROCOMPACT_BY_INTENSITY: Partial<
  Record<ContextBudgetIntensity, NonNullable<ContextBudgetProfile["microcompact"]>>
> = {
  aggressive: { enabled: true, keepRecentToolResults: 2 },
  balanced: { enabled: true, keepRecentToolResults: 3 },
};

const POST_COMPACT_FILE_RESTORE_BY_INTENSITY: Record<
  ContextBudgetIntensity,
  ContextBudgetProfile["postCompactFileRestore"]
> = {
  aggressive: { maxFiles: 2, maxFileTokens: 2_000, maxTotalTokens: 8_000 },
  balanced: { maxFiles: 3, maxFileTokens: 3_000, maxTotalTokens: 20_000 },
  light: { maxFiles: 5, maxFileTokens: 5_000, maxTotalTokens: 50_000 },
};

const STANDARD_POST_COMPACT_FILE_RESTORE: ContextBudgetProfile["postCompactFileRestore"] = {
  maxFiles: 5,
  maxFileTokens: 5_000,
  maxTotalTokens: 50_000,
};

export function resolveContextBudgetProfile(input: {
  contextWindow?: number;
  maxOutputTokens?: number;
  configuredSkillMetadataBudget?: number;
}): ContextBudgetProfile {
  const mode = resolveContextBudgetMode(input.contextWindow);
  const intensity = resolveContextBudgetIntensity(input.contextWindow);
  const policyConfig = {
    ...(input.contextWindow === undefined ? {} : { contextWindow: input.contextWindow }),
    ...(input.maxOutputTokens === undefined ? {} : { maxOutputTokens: input.maxOutputTokens }),
  };
  const outputReserveTokens = getAutoCompactOutputReserveTokens(policyConfig);
  const bufferTokens = getAutoCompactBufferTokens(policyConfig);
  const autoCompactThreshold = getAutoCompactThreshold(policyConfig);

  if (mode === "standard" || intensity === undefined) {
    return {
      mode,
      contextWindow: input.contextWindow,
      outputReserveTokens,
      bufferTokens,
      autoCompactThreshold,
      toolResultMaxBytes: DEFAULT_TOOL_RESULT_MAX_BYTES,
      readDefaultMaxLines: READ_DEFAULT_MAX_LINES,
      skillsMetadataBudget: input.configuredSkillMetadataBudget ?? DEFAULT_SKILL_METADATA_BUDGET,
      postCompactFileRestore: { ...STANDARD_POST_COMPACT_FILE_RESTORE },
      promptTrim: {
        dropDesktopContext: false,
        dropFinishingWork: false,
        dropMemoryNotes: false,
      },
      autoDeferTools: false,
    };
  }

  const toolResultMaxBytes = clamp(
    Math.floor(autoCompactThreshold * ESTIMATED_BYTES_PER_TOKEN * SLIM_TOOL_RESULT_THRESHOLD_RATIO),
    MIN_SLIM_TOOL_RESULT_MAX_BYTES,
    DEFAULT_TOOL_RESULT_MAX_BYTES,
  );
  const readDefaultMaxLines = clamp(
    Math.floor(toolResultMaxBytes / ESTIMATED_READ_BYTES_PER_LINE),
    MIN_SLIM_READ_MAX_LINES,
    READ_DEFAULT_MAX_LINES,
  );
  const tierSkillsBudget = SKILLS_METADATA_BUDGET_BY_INTENSITY[intensity];

  return {
    mode,
    intensity,
    contextWindow: input.contextWindow,
    outputReserveTokens,
    bufferTokens,
    autoCompactThreshold,
    toolResultMaxBytes,
    readDefaultMaxLines,
    skillsMetadataBudget: Math.min(
      input.configuredSkillMetadataBudget ?? DEFAULT_SKILL_METADATA_BUDGET,
      tierSkillsBudget,
    ),
    ...(MICROCOMPACT_BY_INTENSITY[intensity]
      ? { microcompact: { ...MICROCOMPACT_BY_INTENSITY[intensity] } }
      : {}),
    postCompactFileRestore: { ...POST_COMPACT_FILE_RESTORE_BY_INTENSITY[intensity] },
    promptTrim: {
      dropDesktopContext: intensity !== "light",
      dropFinishingWork: intensity === "aggressive",
      dropMemoryNotes: intensity === "aggressive",
    },
    autoDeferTools: true,
  };
}

/**
 * 把 profile 的模型可见字节上限应用到工具自身的 resultBudget。
 * exempt 用于 CUA 原子帧、已自行 bounded 的结果和未知模型。
 */
export function applyContextBudgetToToolResultBudget(
  budget: ToolResultBudget,
  input: {
    contextWindow?: number;
    maxOutputTokens?: number;
    exempt?: boolean;
  },
): ToolResultBudget {
  if (input.exempt === true) return budget;
  const profile = resolveContextBudgetProfile({
    contextWindow: input.contextWindow,
    maxOutputTokens: input.maxOutputTokens,
  });
  if (profile.mode !== "slim") return budget;
  return {
    ...budget,
    maxInlineBytes: Math.min(budget.maxInlineBytes, profile.toolResultMaxBytes),
    maxModelBytes: Math.min(budget.maxModelBytes, profile.toolResultMaxBytes),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
