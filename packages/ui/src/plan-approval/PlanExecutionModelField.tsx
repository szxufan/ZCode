import { useMemo, useRef, useState } from "react";
import { TID_PLAN_APPROVAL_EXECUTION_MODEL_TRIGGER } from "@zcode/shared/test-ids";
import { ZCODE_AGENT_PROVIDER } from "@zcode/shared";
import { ThoughtLevelCycleControl } from "@/chat-input-toolbar/ThoughtLevelCycleControl.js";
import { ModelConfigSelect } from "@/ModelConfigSelect.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { PlanExecutionModelFieldProps } from "./contract.js";
import { usePlanExecutionModelChoices } from "./usePlanExecutionModelChoices.js";

const NEVER_LOCKED = () => false;

/**
 * 审批弹窗里的「执行模型」（docs/specs/plan-approval-execution-model.md）：清单与 composer 同源，
 * 「会话模型」排第一。选中具体模型后，右侧是同一份独立思考控件，用来调整这次执行的思考档。
 * 选中值由弹窗宿主持有，不写草稿、不写 workspace default；只有批准时才经既有会话模型切换路径生效。
 */
export function PlanExecutionModelField({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  sessionModel,
  value,
  onChange,
  disabled = false,
}: PlanExecutionModelFieldProps) {
  const { intl } = useZCodeIntl();
  const choices = usePlanExecutionModelChoices({
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(remoteSessionId ? { remoteSessionId } : {}),
    sessionModel,
  });
  const current = choices.describe(value);
  // ModelConfigSelect 是 memo 组件：内联数组每次渲染都是新引用。
  const leadingItems = useMemo(() => [choices.sessionItem], [choices.sessionItem]);
  const levelTriggerRef = useRef<HTMLSpanElement | null>(null);
  const [levelOpen, setLevelOpen] = useState(false);
  // 「会话模型」不换模，也就没有可调的执行档位。
  const thoughtOption = choices.thoughtOptionOf(value);
  const fieldDisabled = disabled || choices.loading;
  if (choices.noCatalog) return null;

  return (
    <div className="flex flex-col gap-1" data-testid="plan-approval-execution-model">
      <div className="text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "chat.elicitation.planApproval.executionModel" })}
      </div>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="inline-flex min-w-0 flex-1">
          <ModelConfigSelect
            modelGroups={choices.groups}
            normalizedValue={current.value}
            triggerLabel={current.label}
            showManageModelsAction={false}
            lockReasonMessage=""
            isItemLocked={NEVER_LOCKED}
            onValueChange={(next) => onChange(choices.pick(next, value))}
            leadingItems={leadingItems}
            // 弹窗在会话底部停靠：菜单向上展开；关闭后不把焦点还给被隐藏的 composer。
            contentSide="top"
            contentAlign="start"
            focusSelectorOnClose={null}
            labelVisibilityClassName="inline-flex min-w-0"
            triggerClassName="h-7 w-full min-w-0 justify-between rounded-lg border border-input-border bg-input px-2 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused"
            triggerLabelClassName="inline-flex min-w-0 flex-1 truncate text-left"
            triggerTestId={TID_PLAN_APPROVAL_EXECUTION_MODEL_TRIGGER}
            disabled={fieldDisabled}
          />
        </span>
        {thoughtOption === null ? null : (
          <ThoughtLevelCycleControl
            intl={intl}
            option={thoughtOption}
            provider={ZCODE_AGENT_PROVIDER}
            disabled={fieldDisabled}
            open={fieldDisabled ? false : levelOpen}
            onOpenChange={setLevelOpen}
            // 弹窗本身停靠在会话底部，关闭档位菜单后没有可恢复的输入框。
            restoreFocusSelector={null}
            triggerRef={levelTriggerRef}
            labelVisibilityClassName="inline-flex"
            triggerClassName="h-7 shrink-0 rounded-lg border border-input-border bg-input px-2 text-foreground hover:border-input-border-hover hover:bg-input"
            onValueChange={(next) => {
              // 只有具体模型的执行选择带档位；「会话模型」不会渲染这个控件。
              if (value.kind !== "model") return;
              onChange({ ...value, reasoningLevel: next });
            }}
          />
        )}
      </div>
      {value.kind === "model" ? (
        <p className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage(
            { id: "chat.elicitation.planApproval.executionModelHint" },
            { model: current.label },
          )}
        </p>
      ) : null}
    </div>
  );
}
