import {
  TID_CHAT_MODEL_SELECT_GROUP,
  TID_CHAT_MODEL_SELECT_ITEM,
  TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM,
  TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER,
  TID_PLAN_APPROVAL_EXECUTION_MODEL_TRIGGER,
  testId,
} from "@zcode/shared/test-ids";

import { clearAppData } from "#e2e/helpers/desktop-app";
import { waitForUpstreamRequest } from "#e2e/helpers/conversation-session-network";
import {
  resolveSeededReplayBaseUrl,
  seedCustomAnthropicMessagesProvider,
} from "#e2e/helpers/custom-openai-provider-store";
import { refreshSeededOpenAIProvidersThroughSettings } from "#e2e/helpers/custom-openai-provider";
import {
  getUpstreamProviderModelValues,
  openModelProviderGroup,
  UPSTREAM_MODEL,
  UPSTREAM_PROVIDER_ID,
  UPSTREAM_PROVIDER_NAME,
} from "#e2e/helpers/upstream-provider";
import {
  E2E_REPLY_TOKEN,
  getV4ModelConfig,
  prepareV4ConversationE2E,
  sendV4Prompt,
  switchV4Mode,
  switchV4Model,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

// 候选用例（manual-review/pending，对应 catalog PEM01、docs/specs/plan-approval-execution-model.md）。
// E2E 只注册了一个上游模型，所以「换模型」在这里表现为在审批弹窗的执行模型字段里重新选中同一模型。
// 本用例证明端到端接线：CLI 声明能力 → 弹窗渲染字段 → 默认 high → 调成 low → 重选同一模型仍保留 low
// → 先 switchModelConfig 后 resolveInteraction 且两处档位一致 → 弹窗关闭、同一轮继续、会话模型保持。
// 切换失败保持弹窗、带修改意见不携带执行模型（PEM02–PEM04）由 UI 单测 settlePlanApproval 与
// ElicitationDialog 覆盖；「会话模型」不渲染档位由 UI 单测覆盖；固定执行模型轮次与创建失败兜底
// （PEM05）由 CLI 单测覆盖。

const PROMPT_MARKER = "E2E_PLAN_EXEC_MODEL";
const ENTER_MARKER = "E2E_PLAN_EXEC_MODEL_ENTER_PLAN";
const EXIT_MARKER = "E2E_PLAN_EXEC_MODEL_EXIT_PLAN";
const PLAN_BODY =
  "E2E_PLAN_EXEC_MODEL_PLAN_BODY: verify the approval dialog offers an execution model.";
const EXIT_TOOL_CALL_ID = "toolu_e2e_plan_exec_model_exit";
const APPROVED_MESSAGE = "User has approved your plan";
const DENIED_MESSAGE = "The plan was not approved by the user.";

describe("conversation session plan approval execution model", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("PEM01: 审批弹窗提供执行模型，选中后批准仍在本轮继续", async function () {
    this.timeout(150_000);
    await prepareV4ConversationE2E({ skipProvider: true });
    // 默认上游夹具只有单档，无法覆盖真实调档。保留同一 Provider/模型与回放地址，
    // 显式声明 low/high 两档，再通过设置页刷新让 Host Registry 读取新 Option Spec。
    await seedCustomAnthropicMessagesProvider({
      baseURL: await resolveSeededReplayBaseUrl(),
      modelId: UPSTREAM_MODEL,
      providerId: UPSTREAM_PROVIDER_ID,
      providerName: UPSTREAM_PROVIDER_NAME,
      reasoningLevel: {
        values: ["low", "high"],
        map: '{"thinking":{"type":"enabled"},"output_config":{"effort":reasoningLevel}}',
      },
    });
    await refreshSeededOpenAIProvidersThroughSettings([UPSTREAM_PROVIDER_NAME]);
    await switchV4Model(UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL, "high");
    await switchV4Mode("yolo");

    const runId = Date.now();
    await sendV4Prompt(
      [
        `${PROMPT_MARKER}_${runId}: enter plan mode and request approval.`,
        `${ENTER_MARKER}: call EnterPlanMode before drafting.`,
        `${EXIT_MARKER}: call ExitPlanMode with the proposed plan.`,
      ].join(" "),
    );
    await waitForV4TimelineContaining(PROMPT_MARKER);
    const activeTask = await waitForV4Pane(
      (snapshot) => snapshot.sessionId !== null && snapshot.sessionId !== "draft",
      "plan approval execution model 没有创建 session",
      30_000,
    );
    const sessionId = activeTask.sessionId;
    if (!sessionId || sessionId === "draft") {
      throw new Error("plan approval execution model sessionId 为空");
    }

    await waitForUpstreamRequest(
      {
        includes: [EXIT_MARKER, "toolu_e2e_plan_exec_model_enter"],
        excludes: ["Generate a concise title", "CRITICAL: Respond with TEXT ONLY"],
      },
      "plan approval execution model ExitPlanMode request",
      60_000,
    );
    await waitForPlanApprovalDialog(60_000);

    // 能力由 CLI 逐请求声明：只有主会话来源的审批才渲染执行模型字段。
    const trigger = $(`[data-testid="${TID_PLAN_APPROVAL_EXECUTION_MODEL_TRIGGER}"]`);
    await trigger.waitForDisplayed({ timeout: 30_000 });
    expect((await getV4ModelConfig()).model).toBe(UPSTREAM_MODEL);

    await trigger.click();
    await pickExecutionModel(UPSTREAM_MODEL);
    await selectExecutionThoughtLevel("low");
    // 重选同一模型不能把已经调整的 low 重置回默认 high。
    await trigger.click();
    await pickExecutionModel(UPSTREAM_MODEL);
    await waitForExecutionThoughtLevel("low");

    await startPlanApprovalCommandCapture();
    let commandFrames: PlanApprovalCommandFrame[] = [];
    try {
      await approvePlanFromDialog();
      await waitForPlanApprovalDialogClosed(30_000);
    } finally {
      commandFrames = await stopPlanApprovalCommandCapture();
    }
    const switchIndex = commandFrames.findIndex((frame) => frame.type === "switchModelConfig");
    const resolveIndex = commandFrames.findIndex((frame) => frame.type === "resolveInteraction");
    expect(switchIndex).toBeGreaterThanOrEqual(0);
    expect(resolveIndex).toBeGreaterThan(switchIndex);
    expect(commandFrames[switchIndex]?.wire).toContain('"thought":"low"');
    expect(commandFrames[resolveIndex]?.wire).toContain('"executionModel"');
    expect(commandFrames[resolveIndex]?.wire).toContain('"reasoningLevel":"low"');
    await waitForUpstreamRequest(
      {
        includes: [EXIT_TOOL_CALL_ID, PLAN_BODY, APPROVED_MESSAGE],
        excludes: [DENIED_MESSAGE, "Generate a concise title", "CRITICAL: Respond with TEXT ONLY"],
      },
      "plan approval execution model continuation request",
      60_000,
    );
    await waitForV4AssistantMessageContaining(E2E_REPLY_TOKEN);
    await waitForV4Pane(
      (snapshot) => snapshot.sessionId === sessionId && !snapshot.canStop,
      "plan approval execution model 批准后的会话没有结束",
      60_000,
    );
    // E2E 只有一个模型：选中的执行模型就是会话当前模型，批准后会话模型保持为它。
    expect((await getV4ModelConfig()).model).toBe(UPSTREAM_MODEL);
  });
});

interface PlanApprovalCommandFrame {
  type: "switchModelConfig" | "resolveInteraction";
  wire: string;
}

/** 非 composer 形态是两级菜单：按稳定 test-id 展开目标 Provider，再选该供应商下的模型。 */
async function pickExecutionModel(model: string): Promise<void> {
  await browser.waitUntil(
    async () => browser.execute(() => Boolean(document.querySelector('[role="menu"]'))),
    { timeout: 10_000, timeoutMsg: "执行模型菜单没有打开" },
  );
  const providerGroupTestId = testId(
    TID_CHAT_MODEL_SELECT_GROUP,
    `registry-provider:${UPSTREAM_PROVIDER_ID}`,
  );
  const modelItemTestIds = getUpstreamProviderModelValues(model, {
    includePlainModelFallback: false,
  }).map((value) => testId(TID_CHAT_MODEL_SELECT_ITEM, value));
  await browser.waitUntil(
    async () => {
      if (await clickExecutionModelOption(modelItemTestIds)) return true;
      await openModelProviderGroup(providerGroupTestId);
      return false;
    },
    {
      timeout: 15_000,
      timeoutMsg: `执行模型菜单里没有模型 ${UPSTREAM_PROVIDER_ID}/${model}`,
    },
  );
}

function clickExecutionModelOption(testIds: readonly string[]): Promise<boolean> {
  return browser.execute((candidateTestIds) => {
    for (const candidateTestId of candidateTestIds) {
      const option = document.querySelector<HTMLElement>(`[data-testid="${candidateTestId}"]`);
      if (!option) continue;
      option.click();
      return true;
    }
    return false;
  }, testIds);
}

async function selectExecutionThoughtLevel(value: string): Promise<void> {
  const trigger = $(
    `[data-testid="plan-approval-execution-model"] [data-testid="${TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER}"]`,
  );
  await trigger.waitForClickable({ timeout: 10_000 });
  await trigger.click();
  const item = $(`[data-testid="${testId(TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM, value)}"]`);
  await item.waitForClickable({ timeout: 10_000 });
  await item.click();
  await waitForExecutionThoughtLevel(value);
}

async function waitForExecutionThoughtLevel(value: string): Promise<void> {
  const trigger = $(
    `[data-testid="plan-approval-execution-model"] [data-testid="${TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER}"]`,
  );
  const expectedLabels = value === "low" ? ["low", "低"] : [value];
  await browser.waitUntil(
    async () => {
      const actual = (await trigger.getAttribute("aria-label"))?.trim().toLowerCase() ?? "";
      return expectedLabels.includes(actual);
    },
    {
      timeout: 10_000,
      timeoutMsg: `执行模型字段没有保留思考档位 ${value}，实际为 ${await trigger.getAttribute("aria-label")}`,
    },
  );
}

async function startPlanApprovalCommandCapture(): Promise<void> {
  await browser.execute(() => {
    const host = window as Window & {
      __planApprovalCommandCapture?: {
        records: PlanApprovalCommandFrame[];
        restore: () => void;
      };
    };
    host.__planApprovalCommandCapture?.restore();
    const records: PlanApprovalCommandFrame[] = [];
    const original = MessagePort.prototype.postMessage;
    host.__planApprovalCommandCapture = {
      records,
      restore: () => {
        MessagePort.prototype.postMessage = original;
      },
    };
    MessagePort.prototype.postMessage = function (
      ...args: [unknown, (Transferable[] | StructuredSerializeOptions)?]
    ) {
      const data = args[0];
      const bytes =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : null;
      const wire = typeof data === "string" ? data : bytes ? new TextDecoder().decode(bytes) : "";
      if (wire.includes("sendConversationCommandV4")) {
        const type = wire.includes('"type":"switchModelConfig"')
          ? "switchModelConfig"
          : wire.includes('"type":"resolveInteraction"')
            ? "resolveInteraction"
            : null;
        if (type) records.push({ type, wire });
      }
      return Reflect.apply(original, this, args);
    };
  });
}

function stopPlanApprovalCommandCapture(): Promise<PlanApprovalCommandFrame[]> {
  return browser.execute(() => {
    const host = window as Window & {
      __planApprovalCommandCapture?: {
        records: PlanApprovalCommandFrame[];
        restore: () => void;
      };
    };
    const capture = host.__planApprovalCommandCapture;
    capture?.restore();
    delete host.__planApprovalCommandCapture;
    return capture?.records ?? [];
  });
}

async function waitForPlanApprovalDialog(timeoutMs: number): Promise<void> {
  let latestDialogText = "";
  await browser.waitUntil(
    async () => {
      latestDialogText = await browser.execute(() => {
        const body = document.querySelector<HTMLElement>('[data-elicitation-dialog-body="true"]');
        return body?.innerText ?? "";
      });
      return ["Approve", "批准"].some((text) => latestDialogText.includes(text));
    },
    {
      timeout: timeoutMs,
      timeoutMsg: `ExitPlanMode 计划审批弹窗没有出现; latest=${latestDialogText}`,
    },
  );
}

async function approvePlanFromDialog(): Promise<void> {
  const approved = await browser.execute(() => {
    const body = document.querySelector<HTMLElement>('[data-elicitation-dialog-body="true"]');
    const approve = Array.from(
      body?.querySelectorAll<HTMLButtonElement>('button[role="option"]') ?? [],
    ).find((button) =>
      ["Approve", "批准"].some((label) => (button.textContent ?? "").includes(label)),
    );
    if (!approve) return false;
    approve.click();
    return true;
  });
  if (!approved) throw new Error("计划审批弹窗里没有找到批准选项");
}

async function waitForPlanApprovalDialogClosed(timeoutMs: number): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute(() => !document.querySelector('[data-elicitation-dialog-footer="true"]')),
    {
      timeout: timeoutMs,
      timeoutMsg: "批准后 ExitPlanMode 计划审批弹窗没有关闭",
    },
  );
}
