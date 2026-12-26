import { BUILTIN_MODEL_PROVIDER_IDS, createUuid } from "@zcode/shared";
import type {
  UsageEntitlementSnapshot,
} from "@zcode/shared";
import type { ProviderSettingsFormProvider } from "@/lib/providerSettingsFormTypes.js";

export function generateId(): string {
  return createUuid();
}

// 智谱账号分组（品牌供应商入口、Start Plan / Coding Plan / Team Plan）已从模型设置移除，
// 模型设置只剩 API Key / 模板创建的自定义供应商。
// 以下 Coding Plan 类型仅供侧栏/会话/用量统计等账号侧保留链路消费。
export type CodingPlanProviderId =
  | typeof BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan
  | typeof BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan
  | typeof BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan
  | typeof BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan
  | typeof BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan
  | typeof BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan;

export interface CodingPlanEntitlementState {
  snapshot: UsageEntitlementSnapshot | null;
  loading: boolean;
  error: string | null;
}

export type ModelProviderNavItem =
  | {
      /** 「功能模型」固定节点：按功能绑定后台用模型（spec：per-feature-model-binding）。 */
      key: string;
      type: "feature-models";
      label: string;
    }
  | {
      key: string;
      type: "custom";
      label: string;
      provider: ProviderSettingsFormProvider;
      statusActive: boolean;
    };

export type ModelProviderNavGroupId = "feature-models" | "custom";

/** 「功能模型」节点的稳定 key；custom 节点 key 带 `custom:` 前缀，不会冲突。 */
export const MODEL_PROVIDER_FEATURE_MODELS_NODE_KEY = "feature-models";

export interface ModelProviderNavGroup {
  id: ModelProviderNavGroupId;
  title: string;
  items: ModelProviderNavItem[];
}
