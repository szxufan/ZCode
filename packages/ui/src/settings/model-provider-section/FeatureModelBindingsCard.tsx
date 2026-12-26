import { useCallback, useMemo, useState } from "react";
import { completeNewModelSelection } from "@zcode/provider";
import { ZCODE_AGENT_PROVIDER, type ModelFeatureId } from "@zcode/shared";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useServices } from "@/hooks/useServices.js";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { buildRegistryModelSelectGroups } from "@/lib/modelSelectionGroups.js";
import { parseModelPickerValue } from "@/lib/zcodeSessionProjection.js";
import { encodeCustomModelValue } from "@/lib/zcodeCustomModelValue.js";
import {
  ModelConfigSelect,
  type ModelSelectFooterAction,
  type ModelSelectGroup,
} from "@/ModelConfigSelect.js";
import { logger } from "@/logger.js";

/** 未绑定哨兵值；normalizedValue 需要非空字符串，footer 动作「清除绑定」选中它。 */
const FEATURE_MODEL_UNBOUND_VALUE = "feature-model:unbound";

const MODEL_ITEM_NEVER_LOCKED = () => false;

interface FeatureRowDescriptor {
  readonly featureId: ModelFeatureId;
  readonly labelId: string;
  readonly descriptionId: string;
}

/** 行清单与 MODEL_FEATURE_IDS 一一对应；新增功能先扩 shared 枚举再补行与文案。 */
const FEATURE_ROWS: readonly FeatureRowDescriptor[] = [
  {
    featureId: "git-commit-message",
    labelId: "settings.modelProvider.featureModels.gitCommitMessage",
    descriptionId: "settings.modelProvider.featureModels.gitCommitMessage.description",
  },
  {
    featureId: "agent-prompt-draft",
    labelId: "settings.modelProvider.featureModels.agentPromptDraft",
    descriptionId: "settings.modelProvider.featureModels.agentPromptDraft.description",
  },
  {
    featureId: "app-control-session",
    labelId: "settings.modelProvider.featureModels.appControlSession",
    descriptionId: "settings.modelProvider.featureModels.appControlSession.description",
  },
] as const;

function isFeatureModelAvailable(
  modelGroups: readonly ModelSelectGroup[],
  value: string,
): boolean {
  return modelGroups.some((group) => group.items.some((item) => item.value === value));
}

/**
 * 「功能模型」详情页：每个后台功能一行模型绑定，未绑定的功能在消费侧禁用
 * （规格：docs/specs/per-feature-model-binding.md）。读写都走本机 Host 的
 * modelSelectionService（SettingsPage 已把本分区固定包在本机 ServiceProvider 内），
 * 不接收 workspace 上下文，防止把绑定写进远端。
 */
export function FeatureModelBindingsCard() {
  const { intl } = useZCodeIntl();
  const services = useServices();
  const [savingFeatureId, setSavingFeatureId] = useState<ModelFeatureId | null>(null);
  const [error, setError] = useState<string | null>(null);

  const service = services.modelSelectionService ?? null;
  const modelSelectionRead = useModelSelectionServiceView(service, Boolean(service));
  const modelSelectionState = modelSelectionRead.state;
  const view = modelSelectionState.status === "ready" ? modelSelectionState.view : null;

  const modelGroups = useMemo(() => {
    if (!view) return [];
    return buildRegistryModelSelectGroups(ZCODE_AGENT_PROVIDER, view, {
      startPlanBadgeLabel: intl.formatMessage({
        id: "settings.modelProvider.connectionMode.startPlanBadge",
      }),
      apiKeyLabel: intl.formatMessage({
        id: "settings.modelProvider.apiKey",
      }),
      codingPlanLabel: intl.formatMessage({
        id: "settings.modelProvider.connectionMode.codingPlan",
      }),
    });
  }, [intl, view]);

  const selectModelLabel = intl.formatMessage({
    id: "settings.modelProvider.featureModels.selectModel",
  });
  const unboundLabel = intl.formatMessage({
    id: "settings.modelProvider.featureModels.unbound",
  });
  const clearBindingLabel = intl.formatMessage({
    id: "settings.modelProvider.featureModels.clearBinding",
  });

  const handleValueChange = useCallback(
    async (featureId: ModelFeatureId, value: string) => {
      if (!service) return;
      setSavingFeatureId(featureId);
      setError(null);
      try {
        if (value === FEATURE_MODEL_UNBOUND_VALUE) {
          await service.setFeatureSelection(featureId, null);
          return;
        }
        // 与子智能体表单同一规则：控件展示 Registry 默认档位，持久化必须保存
        // completeNewModelSelection 补齐后的完整 Selection，不能让界面有值而执行缺档位。
        const completed = view
          ? completeNewModelSelection(view, parseModelPickerValue(value))
          : undefined;
        if (!completed) return;
        await service.setFeatureSelection(featureId, completed);
      } catch (cause) {
        logger.error("[FeatureModelBindingsCard] 保存功能模型绑定失败", cause);
        setError(intl.formatMessage({ id: "settings.modelProvider.featureModels.saveFailed" }));
      } finally {
        setSavingFeatureId(null);
      }
    },
    [intl, service, view],
  );

  return (
    <div className="flex flex-col gap-4">
      <p className="text-ui-base leading-6 text-foreground-subtle">
        {intl.formatMessage({ id: "settings.modelProvider.featureModels.description" })}
      </p>
      <SettingsGroupCard>
        {FEATURE_ROWS.map(({ featureId, labelId, descriptionId }) => {
          const bound = view?.featureSelections[featureId];
          const value = bound
            ? encodeCustomModelValue(bound.providerId, bound.modelId)
            : FEATURE_MODEL_UNBOUND_VALUE;
          // 目录未就绪时保留原绑定不判失效；只有目录就绪且不含该模型才提示重选。
          const available = !bound || !view || isFeatureModelAvailable(modelGroups, value);
          const triggerLabel = !bound
            ? unboundLabel
            : !available
              ? selectModelLabel
              : `${bound.providerId}/${bound.modelId}`;
          const footerActions: ModelSelectFooterAction[] = [
            {
              key: `feature-model:clear:${featureId}`,
              label: clearBindingLabel,
              onSelect: () => void handleValueChange(featureId, FEATURE_MODEL_UNBOUND_VALUE),
              selected: !bound,
            },
          ];
          return (
            <SettingsRow
              key={featureId}
              label={intl.formatMessage({ id: labelId })}
              description={intl.formatMessage({ id: descriptionId })}
              control={
                <ModelConfigSelect
                  modelGroups={modelGroups}
                  normalizedValue={value}
                  triggerLabel={triggerLabel}
                  showManageModelsAction={false}
                  lockReasonMessage=""
                  isItemLocked={MODEL_ITEM_NEVER_LOCKED}
                  onValueChange={(next) => void handleValueChange(featureId, next)}
                  footerActions={footerActions}
                  manageModelsLabel={intl.formatMessage({
                    id: "chat.toolbar.model.manageModels",
                  })}
                  contentSide="top"
                  contentAlign="end"
                  focusSelectorOnClose={null}
                  labelVisibilityClassName="inline-flex min-w-0"
                  triggerClassName="h-8 w-fit max-w-52 min-w-0 justify-between rounded-lg border border-input-border bg-input px-3 py-1.5 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused"
                  triggerLabelClassName="inline-flex min-w-0 truncate text-left"
                  disabled={savingFeatureId === featureId || !service}
                  triggerTestId={`settings-feature-model-trigger:${featureId}`}
                />
              }
            />
          );
        })}
      </SettingsGroupCard>
      {modelSelectionState.status === "loading" ? (
        <p className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "common.loading" })}
        </p>
      ) : null}
      {modelSelectionState.status === "error" ? (
        <p className="text-ui-base text-destructive">
          {intl.formatMessage({ id: "settings.modelProvider.featureModels.loadFailed" })}
        </p>
      ) : null}
      {error ? <p className="text-ui-base text-destructive">{error}</p> : null}
    </div>
  );
}
