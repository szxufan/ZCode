import type { Event } from "@zcode/rpc";
import { ServiceChannels } from "@zcode/shared";
import type { FeatureModelSelections, ModelFeatureId } from "@zcode/shared/model-selection";
import {
  EMPTY_FEATURE_SELECTIONS,
  type ModelConfigObject,
  type ModelId,
  type ModelSelection,
  type ModelSelectionFacade,
  type ModelSelectionView,
  type ModelSelectionViewInput,
  type ProviderConfigObject,
  type ProviderId,
  type ProviderSettingsFacade,
  type ProviderSettingsCreationResult,
  type ModelConfigResolution,
  type ProviderSettingsView,
  type ResolveModelConfigInput,
  type SavePersonalModelDraftInput,
  type ImportDiscoveredProviderModelsInput,
  type ImportDiscoveredProviderModelsResult,
  type ProviderModelDiscoveryCandidate,
  type ProviderModelDiscoveryResult,
  isApiKeyAccess,
  resolveProviderConnectionFingerprint,
} from "@zcode/provider";
import { createServiceDescriptor } from "../descriptors.js";
import type { ModelConnectivityResult } from "@zcode/shared";
import { createServiceLogger } from "../logger/serviceLogger.js";
import type { ProviderModelDiscoveryClient } from "./openAIModelDiscoveryClient.js";

export type {
  ProviderSettingsProviderView,
  ModelSelectionView,
  ModelSelectionViewInput,
  ProviderSettingsView,
} from "@zcode/provider";

export interface IProviderSettingsService {
  readonly onDidChange: Event<ProviderSettingsView>;
  getView(): Promise<ProviderSettingsView>;
  refresh(reason: string): Promise<ProviderSettingsView>;
  createPersonalProvider(
    input?: Parameters<ProviderSettingsFacade["createPersonalProvider"]>[0],
  ): Promise<ProviderSettingsCreationResult>;
  resolveModelConfig(input: ResolveModelConfigInput): Promise<ModelConfigResolution>;
  savePersonalProviderOverlay(
    providerId: ProviderId,
    config: ProviderConfigObject,
    metadata?: Parameters<ProviderSettingsFacade["savePersonalProviderOverlay"]>[2],
  ): Promise<ProviderSettingsView>;
  deletePersonalProvider(providerId: ProviderId): Promise<ProviderSettingsView>;
  reorderPersonalProviders(providerIds: readonly ProviderId[]): Promise<ProviderSettingsView>;
  reorderPersonalModels(
    providerId: ProviderId,
    modelIds: readonly ModelId[],
  ): Promise<ProviderSettingsView>;
  addPersonalModel(
    providerId: ProviderId,
    modelId: ModelId,
    config: ModelConfigObject,
    useRecommendedConfig?: boolean,
  ): Promise<ProviderSettingsView>;
  renamePersonalModel(
    providerId: ProviderId,
    currentModelId: ModelId,
    nextModelId: ModelId,
  ): Promise<ProviderSettingsView>;
  deletePersonalModel(providerId: ProviderId, modelId: ModelId): Promise<ProviderSettingsView>;
  savePersonalModelDraft(input: SavePersonalModelDraftInput): Promise<ProviderSettingsView>;
  setPersonalModelEnabled(
    providerId: ProviderId,
    modelId: ModelId,
    enabled: boolean,
  ): Promise<ProviderSettingsView>;
  /** 测试已经保存并进入目标 Environment Registry 的正式 Model。 */
  testModelConnectivity(
    input: ProviderSettingsConnectivityRequest,
  ): Promise<ModelConnectivityResult>;
  /** 第一阶段：请求 /models 并返回候选预览；不写入 Personal Config、不刷新 Registry。 */
  discoverProviderModels(providerId: ProviderId): Promise<ProviderModelDiscoveryResult>;
  /** 第二阶段：只导入选中的新模型；连接指纹不一致或成员已过期时拒绝写入。 */
  importDiscoveredProviderModels(
    input: ImportDiscoveredProviderModelsInput,
  ): Promise<ImportDiscoveredProviderModelsResult>;
}

export const IProviderSettingsService = createServiceDescriptor<IProviderSettingsService>(
  ServiceChannels.ProviderSettings,
);

export interface ProviderSettingsConnectivityTestInput {
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly providerId: ProviderId;
  readonly modelId: ModelId;
}

export interface ProviderSettingsConnectivityRequest {
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly providerId: ProviderId;
  readonly modelId: ModelId;
}

export type ProviderSettingsConnectivityTester = (
  input: ProviderSettingsConnectivityTestInput,
) => Promise<ModelConnectivityResult>;

export interface IModelSelectionService {
  readonly onDidChange: Event<ModelSelectionView>;
  getView(input?: ModelSelectionViewInput): Promise<ModelSelectionView>;
  /**
   * 写入/清除单个功能的模型绑定（规格：docs/specs/per-feature-model-binding.md）。
   * 唯一写入路径；未装配 featureSelectionsSource 的 Environment 调用即报错。
   */
  setFeatureSelection(
    featureId: ModelFeatureId,
    selection: ModelSelection | null,
  ): Promise<void>;
}

/** 功能绑定的文件源端口；由 provider-node 的 Repository 实现。 */
export interface ModelSelectionFeatureSelectionsSource {
  readFeatureSelections(): Promise<FeatureModelSelections>;
  saveFeatureSelection(
    featureId: ModelFeatureId,
    selection: ModelSelection | null,
  ): Promise<void>;
  onDidChange?(listener: () => void): () => void;
}

export const IModelSelectionService = createServiceDescriptor<IModelSelectionService>(
  ServiceChannels.ModelSelection,
);

export function createProviderSettingsService(
  facade: ProviderSettingsFacade,
  ensureReady: () => Promise<void> = async () => {},
  testConnectivity?: ProviderSettingsConnectivityTester,
  discoverModels?: ProviderModelDiscoveryClient,
): IProviderSettingsService {
  return {
    onDidChange: toEvent((listener) => facade.onDidChange(listener)),
    getView: async () => {
      await ensureReady();
      return facade.getView();
    },
    refresh: async (reason) => {
      await ensureReady();
      return facade.refresh(reason);
    },
    createPersonalProvider: async (input) => {
      await ensureReady();
      return facade.createPersonalProvider(input);
    },
    resolveModelConfig: async (input) => {
      await ensureReady();
      return facade.resolveModelConfig(input);
    },
    savePersonalProviderOverlay: async (providerId, config, metadata) => {
      await ensureReady();
      return facade.savePersonalProviderOverlay(providerId, config, metadata);
    },
    deletePersonalProvider: async (providerId) => {
      await ensureReady();
      return facade.deletePersonalProvider(providerId);
    },
    reorderPersonalProviders: async (providerIds) => {
      await ensureReady();
      return facade.reorderPersonalProviders(providerIds);
    },
    reorderPersonalModels: async (providerId, modelIds) => {
      await ensureReady();
      return facade.reorderPersonalModels(providerId, modelIds);
    },
    addPersonalModel: async (providerId, modelId, config, useRecommendedConfig) => {
      await ensureReady();
      return facade.addPersonalModel(providerId, modelId, config, useRecommendedConfig);
    },
    renamePersonalModel: async (providerId, currentModelId, nextModelId) => {
      await ensureReady();
      return facade.renamePersonalModel(providerId, currentModelId, nextModelId);
    },
    deletePersonalModel: async (providerId, modelId) => {
      await ensureReady();
      return facade.deletePersonalModel(providerId, modelId);
    },
    savePersonalModelDraft: async (input) => {
      await ensureReady();
      return facade.savePersonalModelDraft(input);
    },
    setPersonalModelEnabled: async (providerId, modelId, enabled) => {
      await ensureReady();
      return facade.setPersonalModelEnabled(providerId, modelId, enabled);
    },
    testModelConnectivity: async (input) => {
      await ensureReady();
      if (!testConnectivity) {
        throw new Error("当前 Environment 未装配模型连通性测试能力");
      }
      await facade.waitForProviderOperations(input.providerId);
      // 禁用对象仍存在于配置视图，但不进入执行 Registry；不能把未发布误报成配置丢失。
      // 只消费操作完成后的公共资格，不另查 Key、权益，也不替代目标 Environment 最终校验。
      const provider = facade
        .getView()
        .providers.find((item) => item.providerId === input.providerId);
      const model = provider?.models.find((item) => item.modelId === input.modelId);
      const unavailable =
        !provider || !provider.enabled
          ? "provider-unavailable"
          : !model || !model.enabled || model.issues.length > 0
            ? "model-unavailable"
            : !provider.executable
              ? "provider-unavailable"
              : !model.executable
                ? "model-unavailable"
                : undefined;
      if (unavailable) {
        return {
          success: false,
          error: {
            code: unavailable,
            message:
              unavailable === "provider-unavailable"
                ? "This provider is currently unavailable for connectivity testing."
                : "This model is currently unavailable for connectivity testing.",
          },
        };
      }
      return testConnectivity({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        providerId: input.providerId,
        modelId: input.modelId,
      });
    },
    discoverProviderModels: async (providerId) => {
      await ensureReady();
      if (!discoverModels) {
        throw new Error("当前 Environment 未装配模型拉取能力");
      }
      // 拉取前等待同 Provider 已完成的写入，确保读到最新连接信息和成员名单。
      await facade.waitForProviderOperations(providerId);
      const view = facade.getView();
      const provider = view.providers.find((item) => item.providerId === providerId);
      if (!provider) throw new Error(`Provider 不存在: ${providerId}`);
      if (!isApiKeyAccess(provider.effectiveConfig.access)) {
        throw new Error("模型拉取仅支持 API Key 供应商");
      }
      if (provider.effectiveConfig.api?.type !== "openai-chat-completions") {
        throw new Error("模型拉取仅支持 OpenAI Chat Completions 供应商");
      }
      const raw = await discoverModels({
        providerConfig: provider.effectiveConfig,
      });
      const existingIds = new Set(provider.models.map((model) => model.modelId));
      const candidates: ProviderModelDiscoveryCandidate[] = raw.candidates.map((candidate) => ({
        modelId: candidate.modelId,
        config: candidate.config,
        existing: existingIds.has(candidate.modelId),
        chatCapable: candidate.chatCapable,
      }));
      return Object.freeze({
        connectionFingerprint: resolveProviderConnectionFingerprint(provider.effectiveConfig),
        candidates: Object.freeze(candidates),
        invalidCount: raw.invalidCount,
      });
    },
    importDiscoveredProviderModels: async (input) => {
      await ensureReady();
      return facade.importDiscoveredModels(input);
    },
  };
}

export function createModelSelectionService(
  facade: ModelSelectionFacade,
  ensureReady: () => Promise<void> = async () => {},
  featureSelectionsSource?: ModelSelectionFeatureSelectionsSource,
): IModelSelectionService & { dispose(): void } {
  const log = createServiceLogger("model-selection");
  let revision = 0;
  let disposed = false;
  const listeners = new Set<(view: ModelSelectionView) => void>();
  const getView = async (input?: ModelSelectionViewInput): Promise<ModelSelectionView> => {
    await ensureReady();
    if (disposed) throw new Error("ModelSelectionService 已 dispose");
    const featureSelections = await featureSelectionsSource?.readFeatureSelections();
    if (disposed) throw new Error("ModelSelectionService 已 dispose");
    const base = facade.getView();
    if (revision < base.revision) revision = base.revision;
    // 纯 Facade 恒输出空 featureSelections；文件真值只在这一处注入 View。
    return Object.freeze({
      ...facade.getView(revision, input),
      featureSelections: Object.freeze({ ...(featureSelections ?? EMPTY_FEATURE_SELECTIONS) }),
    });
  };
  const emit = (): void => {
    if (disposed) return;
    revision += 1;
    void getView().then(
      (view) => {
        if (disposed) return;
        for (const listener of listeners) listener(view);
      },
      (error: unknown) => {
        // Registry 事件触发的异步 View 重建没有 owner；Host dispose 后它仍会继续
        // 读取已释放的配置仓库，并形成未处理 rejection。dispose 是明确的取消边界；仅在服务
        // 仍存活时记录真实读取失败。
        if (disposed) return;
        log.warn(undefined, `ModelSelection View 刷新失败: ${String(error)}`);
      },
    );
  };
  const disposeFacade = facade.onDidChange(emit);
  const disposeFeatureSelections = featureSelectionsSource?.onDidChange?.(emit);

  return {
    onDidChange: (listener) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    getView,
    setFeatureSelection: async (featureId, selection) => {
      await ensureReady();
      if (disposed) throw new Error("ModelSelectionService 已 dispose");
      if (!featureSelectionsSource) {
        throw new Error("当前 Environment 未装配功能模型绑定存储");
      }
      await featureSelectionsSource.saveFeatureSelection(featureId, selection);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      disposeFacade();
      disposeFeatureSelections?.();
      listeners.clear();
    },
  };
}

function toEvent<T>(subscribe: (listener: (event: T) => void) => () => void): Event<T> {
  return (listener) => {
    const dispose = subscribe(listener);
    return { dispose };
  };
}
