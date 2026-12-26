import {
  createModel as createExecutableModel,
  type AiSdkModelAdapter,
  type CreateAiSdkModelOptions,
} from "@zcode/adapters/model";
import { afterEach } from "vitest";
import { type ModelEvent, type ModelRequest, type ModelResult } from "@zcode/contracts";
import {
  completeNewModelSelection,
  ModelConfig,
  ModelOptionSpecsConfig,
  ModelPropertiesConfig,
  ProviderRegistry,
  type Provider,
} from "@zcode/provider";
import { createZCodeApp } from "../../src/app/create-app.js";
import type { ZCodeApp, ZCodeAppOptions } from "../../src/app/types.js";
import { createApiKeyProviderConfig } from "../provider-config-fixtures.js";

const DEFAULT_TEST_MODEL = {
  providerId: "zai",
  modelId: "glm-4.6",
} as const;

export interface RegistryBackedTestModelExecution {
  providerId: string;
  modelId: string;
}

export interface RegistryBackedTestModelExecutor {
  generateText(
    request: ModelRequest,
    execution: RegistryBackedTestModelExecution,
  ): Promise<ModelResult>;
  streamText?(
    request: ModelRequest,
    execution: RegistryBackedTestModelExecution,
  ): AsyncIterable<ModelEvent>;
}

type RegistryBackedTestAppOptions = Omit<ZCodeAppOptions, "providerRegistry"> & {
  modelExecutor?: RegistryBackedTestModelExecutor;
  providerRegistry?: ZCodeAppOptions["providerRegistry"];
  /**
   * 旧测试选项（全局默认模型已移除）：非 resume 且未显式传 runtimeConfig.modelSelection 时
   * 映射为显式 runtimeConfig.modelSelection；显式 undefined 保持未绑定。
   */
  configuredDefaultModelSelection?: {
    providerId: string;
    modelId: string;
    options?: { reasoningLevel?: string };
  };
};

const openedApps: Awaited<ReturnType<typeof createZCodeApp>>[] = [];

afterEach(async () => {
  // 仅关闭数据库会留下 App 的配置 watcher，后续用例持续累积监听和读取；按 App 所有权回收。
  for (const app of openedApps.splice(0)) await app.close?.();
});

export async function createRegistryBackedTestApp(
  options: RegistryBackedTestAppOptions = {},
): Promise<ZCodeApp> {
  const modelSelections = collectModelSelections(options);
  const providerRegistry = options.providerRegistry ?? createTestProviderRegistry(modelSelections);
  const { modelExecutor, ...appOptions } = options;

  // 测试用例的选择可能只写身份不写档位（旧 registry 首项兜底会代为补齐）；
  // 基座对齐 completeNewModelSelection 语义补最高档。
  const completeSelection = (
    selection: { providerId: string; modelId: string; options?: { reasoningLevel?: string } },
  ) =>
    completeNewModelSelection(providerRegistry.getView(), {
      providerId: selection.providerId,
      modelId: selection.modelId,
      ...(selection.options ? { options: selection.options } : {}),
    }) ?? { ...selection, options: { reasoningLevel: "medium" } };

  // 全局默认模型已移除（docs/specs/per-feature-model-binding.md）：测试用例传
  // configuredDefaultModelSelection 的意图是「这个新 App 用这个模型」，基座把它
  // 映射为显式 runtimeConfig.modelSelection。旧行为下 resume 忽略该默认、显式传
  // undefined 表示未绑定，两者都不能回落基座默认测试模型；只有两者都没传时补一个默认测试模型，
  // 避免每个无关用例都要显式写选择。
  const legacyConfiguredDefault =
    "configuredDefaultModelSelection" in options
      ? options.configuredDefaultModelSelection
      : DEFAULT_TEST_MODEL;
  const injectedSelection =
    !options.resume && !appOptions.runtimeConfig?.modelSelection ? legacyConfiguredDefault : undefined;

  const app = await createZCodeApp({
    ...appOptions,
    runtimeConfig: {
      ...appOptions.runtimeConfig,
      // 测试基座默认关闭标题生成，避免无关 Session 测试产生额外模型调用与事件。
      titleGeneration: appOptions.runtimeConfig?.titleGeneration ?? { enabled: false },
      ...(injectedSelection ? { modelSelection: completeSelection(injectedSelection) } : {}),
    },
    providerRegistry,
    ...(modelExecutor ? { modelAdapter: createRegistryBackedTestModelAdapter(modelExecutor) } : {}),
  });
  openedApps.push(app);
  return app;
}

export function createTestProviderRegistry(
  modelSelections: readonly { providerId: string; modelId: string }[] = [DEFAULT_TEST_MODEL],
): ProviderRegistry {
  const orderedSelections = dedupeModelSelections([DEFAULT_TEST_MODEL, ...modelSelections]);
  const modelsByProvider = new Map<string, string[]>();
  for (const selection of orderedSelections) {
    const providerId = String(selection.providerId);
    const modelId = String(selection.modelId);
    const models = modelsByProvider.get(providerId) ?? [];
    models.push(modelId);
    modelsByProvider.set(providerId, models);
  }

  const providers: Provider[] = Array.from(modelsByProvider, ([providerId, modelIds]) => ({
    providerId,
    config: createApiKeyProviderConfig({
      apiFormat: "anthropic-messages",
      apiKey: "registry-test-key",
      baseURL: `https://${providerId}.registry.test`,
      models: modelIds,
    }),
    models: modelIds.map((modelId) => ({
      modelId,
      config: createTestModelConfig(),
    })),
  }));
  return new ProviderRegistry(providers);
}

function createTestModelConfig(): ModelConfig {
  const reasoningLevels = ["low", "medium", "high", "deep"] as const;
  return new ModelConfig({
    enabled: true,
    visibility: "visible",

    properties: new ModelPropertiesConfig({
      requiresMfjsToolSchema: false,
      contextWindow: 1_000_000,
      inputFormat: {
        supportsText: true,
        supportsImage: true,
        supportsVideo: true,
        supportsAudio: false,
        supportsPdf: true,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsJsonSchemaOutput: true,
      supportsNativeWebSearch: false,
      supportsMidConversationSystem: false,
    }),
    optionSpecs: new ModelOptionSpecsConfig({
      reasoningLevel: {
        values: reasoningLevels,
        map: '{"output_config":{"effort":reasoningLevel}}',
      },
      maxOutputTokens: {
        max: 1_000_000,
        map: '{"max_tokens":maxOutputTokens}',
      },
    }),
  });
}

function collectModelSelections(
  options: RegistryBackedTestAppOptions,
): { providerId: string; modelId: string }[] {
  const selections: { providerId: string; modelId: string }[] = [];
  const add = (selection: { providerId: string; modelId: string } | undefined) => {
    if (selection) selections.push(selection);
  };
  if (options.runtimeConfig?.modelSelection) {
    selections.push(options.runtimeConfig.modelSelection);
  }
  add(options.runtimeConfig?.titleGeneration?.modelSelection);
  if (options.configuredDefaultModelSelection) {
    selections.push(options.configuredDefaultModelSelection);
  }
  return selections;
}

function dedupeModelSelections(
  selections: readonly { providerId: string; modelId: string }[],
): { providerId: string; modelId: string }[] {
  const seen = new Set<string>();
  return selections.filter((selection) => {
    const key = `${String(selection.providerId)}/${String(selection.modelId)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function createRegistryBackedTestModelAdapter(
  executor: RegistryBackedTestModelExecutor,
): AiSdkModelAdapter {
  return {
    addStatusSink: () => {},
    createModel: (input: CreateAiSdkModelOptions) => {
      const execution = (request: ModelRequest): RegistryBackedTestModelExecution => ({
        providerId: input.providerId,
        modelId: input.modelId,
      });
      return createExecutableModel({
        providerId: input.providerId,
        modelId: input.modelId,
        displayName: input.displayName,
        properties: input.modelConfig.properties,
        optionSpecs: input.modelConfig.optionSpecs,
        options: input.options,
        executor: {
          generateText: (request) => executor.generateText(request, execution(request)),
          streamText: (request) =>
            executor.streamText?.(request, execution(request)) ??
            streamResult(executor.generateText(request, execution(request))),
        },
      });
    },
    setModelIoFullRetentionEnabled: () => {},
  } as unknown as AiSdkModelAdapter;
}

async function* streamResult(result: Promise<ModelResult>): AsyncIterable<ModelEvent> {
  const resolved = await result;
  if (resolved.text) {
    yield { id: "bootstrap-test-text", type: "text_start" };
    yield { id: "bootstrap-test-text", text: resolved.text, type: "text_delta" };
    yield { id: "bootstrap-test-text", type: "text_end" };
  }
  yield {
    finishReason: resolved.finishReason,
    type: "finish",
    usage: resolved.usage,
  };
}
