// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZCODE_AGENT_PROVIDER } from "@zcode/shared";
import type { ActionAvailability } from "@zcode/shared/zcode-protocol-v4";
import { TID_CHAT_CONTEXT_USAGE_COMPRESS_BUTTON } from "@zcode/shared/test-ids";
import { LOCALE_MESSAGES } from "@/i18n/localeMessages.js";
import {
  ChatContextUsage,
  resolveContextCompactActionState,
} from "@/chat-input-toolbar/contextUsage.js";

// 上下文容量面板「压缩」按钮（docs/specs/chat-context-usage-compact-action.md）：
// 可见/禁用只读 CLI 投影的 availability.compact；点击等价于输入框提交 /compact，并先收起 hover 面板。
// 这里覆盖状态表与派发接线；Radix HoverCard/Tooltip 的真实指针时序由 Electron E2E 覆盖。

const mocks = vi.hoisted(() => ({
  contextProps: {
    open: false,
    onOpenChange: undefined as ((open: boolean) => void) | undefined,
  },
  resetUi: undefined as unknown,
}));

// HoverCard 始终渲染内容，并记录受控 open 与 onOpenChange，供用例模拟打开并断言收起。
vi.mock("@/components/ai-elements/context.js", async () => {
  const React = await import("react");
  return {
    Context: ({
      children,
      open,
      onOpenChange,
    }: {
      children: ReactNode;
      open: boolean;
      onOpenChange: (open: boolean) => void;
    }) => {
      mocks.contextProps = { open, onOpenChange };
      return createElement(
        "div",
        { "data-testid": "mock-context", "data-open": String(open) },
        children,
      );
    },
    ContextContent: ({ children }: { children: ReactNode }) =>
      React.createElement("div", null, children),
    ContextContentBody: ({ children }: { children: ReactNode }) =>
      React.createElement("div", null, children),
    ContextTrigger: () => React.createElement("button", { type: "button" }),
  };
});

// Tooltip 只保留 title 文本，用来断言默认提示与禁用原因。
vi.mock("@/ControlHintTooltip.js", async () => {
  const React = await import("react");
  return {
    ControlHintTooltip: ({
      children,
      title,
    }: {
      children: ReactNode;
      title: ReactNode;
    }) =>
      React.createElement(
        "span",
        { "data-tooltip": typeof title === "string" ? title : "" },
        children,
      ),
  };
});

// 额度重置控制器与压缩按钮无关；给一份没有任何重置机会的最小控制器。
vi.mock("@/hooks/useCodingPlanQuotaResetUi.js", () => ({
  useCodingPlanQuotaResetUi: () => mocks.resetUi,
}));

vi.mock("@/store/TabStoreProvider.js", () => ({
  useOptionalTabStore: () => true,
}));

function createResetUiController() {
  const typeController = {
    entry: null,
    opportunityVisible: false,
    processing: false,
    done: false,
    statusVisible: false,
    reset: async () => {},
  };
  return {
    enabled: false,
    ...typeController,
    week: typeController,
    reserveAutomaticCompletion: vi.fn(),
    commitAutomaticCompletion: vi.fn(() => false),
    releaseAutomaticCompletion: vi.fn(),
  };
}

// 与 IntlProvider.createIntl 同一口径，直接读真实文案表。
function createTestIntl(locale: "zh-CN" | "en-US") {
  const messages = LOCALE_MESSAGES[locale];
  return {
    formatMessage(
      { id }: { id: string },
      values?: Record<string, string | number>,
    ): string {
      let message = messages[id] ?? id;
      for (const [key, value] of Object.entries(values ?? {})) {
        message = message.replaceAll(`{${key}}`, String(value));
      }
      return message;
    },
  };
}

const ALLOWED: ActionAvailability = { allowed: true };
const COMPACTING: ActionAvailability = {
  allowed: false,
  reasonCode: "compactOperationLock",
};
const DRAFT: ActionAvailability = {
  allowed: false,
  reasonCode: "idleCannotCompact",
};

function renderPanel(
  options: {
    onSendCompressionCommand?: (command: string) => void;
    compressionDisabled?: boolean;
    compactAvailability?: ActionAvailability | null;
    used?: number;
    locale?: "zh-CN" | "en-US";
  } = {},
) {
  const locale = options.locale ?? "zh-CN";
  const onSendCompressionCommand = options.onSendCompressionCommand ?? vi.fn();
  render(
    createElement(ChatContextUsage, {
      taskUsage: { used: options.used ?? 80_000, size: 200_000 },
      selectedProvider: ZCODE_AGENT_PROVIDER,
      intl: createTestIntl(locale),
      locale,
      onSendCompressionCommand,
      compressionDisabled: options.compressionDisabled,
      compactAvailability: options.compactAvailability ?? null,
    }),
  );
  return { onSendCompressionCommand };
}

function getButton(): HTMLElement | null {
  return screen.queryByTestId(TID_CHAT_CONTEXT_USAGE_COMPRESS_BUTTON);
}

function getTooltip(): string {
  return (
    getButton()?.closest("[data-tooltip]")?.getAttribute("data-tooltip") ?? ""
  );
}

function openPanel() {
  act(() => mocks.contextProps.onOpenChange?.(true));
  expect(mocks.contextProps.open).toBe(true);
}

afterEach(() => {
  cleanup();
  mocks.contextProps = { open: false, onOpenChange: undefined };
});

describe("resolveContextCompactActionState", () => {
  it.each([
    // 没有 handler、没有投影，或 draft 阶段没有可压缩上下文：不渲染。
    {
      name: "未提供 handler",
      hasHandler: false,
      availability: ALLOWED,
      disabled: false,
      expected: { visible: false, disabled: true, reasonCode: null },
    },
    {
      name: "没有投影（null）",
      hasHandler: true,
      availability: null,
      disabled: false,
      expected: { visible: false, disabled: true, reasonCode: null },
    },
    {
      name: "没有投影（undefined）",
      hasHandler: true,
      availability: undefined,
      disabled: false,
      expected: { visible: false, disabled: true, reasonCode: null },
    },
    {
      name: "draft 无可压缩上下文",
      hasHandler: true,
      availability: DRAFT,
      disabled: false,
      expected: { visible: false, disabled: true, reasonCode: null },
    },
    {
      name: "draft 且 composer 禁用",
      hasHandler: true,
      availability: DRAFT,
      disabled: true,
      expected: { visible: false, disabled: true, reasonCode: null },
    },
    // 允许：跟随 composer 禁用态。
    {
      name: "允许",
      hasHandler: true,
      availability: ALLOWED,
      disabled: false,
      expected: { visible: true, disabled: false, reasonCode: null },
    },
    {
      name: "允许但 composer 禁用",
      hasHandler: true,
      availability: ALLOWED,
      disabled: true,
      expected: { visible: true, disabled: true, reasonCode: null },
    },
    // 拒绝：一律禁用并带出 guard id，未知 reasonCode 也不放开。
    {
      name: "压缩进行中",
      hasHandler: true,
      availability: COMPACTING,
      disabled: false,
      expected: {
        visible: true,
        disabled: true,
        reasonCode: "compactOperationLock",
      },
    },
    {
      name: "压缩进行中且 composer 禁用",
      hasHandler: true,
      availability: COMPACTING,
      disabled: true,
      expected: {
        visible: true,
        disabled: true,
        reasonCode: "compactOperationLock",
      },
    },
    {
      name: "未知 reasonCode fail-closed",
      hasHandler: true,
      availability: { allowed: false, reasonCode: "someFutureGuard" },
      disabled: false,
      expected: {
        visible: true,
        disabled: true,
        reasonCode: "someFutureGuard",
      },
    },
  ])("$name", ({ hasHandler, availability, disabled, expected }) => {
    expect(
      resolveContextCompactActionState({ hasHandler, availability, disabled }),
    ).toEqual(expected);
  });
});

describe("ChatContextUsage「压缩」按钮", () => {
  beforeEach(() => {
    mocks.resetUi = createResetUiController();
  });

  it("门禁允许时渲染按钮，文案沿用既有 i18n", () => {
    renderPanel({ compactAvailability: ALLOWED });
    expect(getButton()?.textContent).toContain("压缩");
    expect(getTooltip()).toBe("发送 /compact 压缩当前上下文");
  });

  it("en-US 下使用英文文案", () => {
    renderPanel({ compactAvailability: ALLOWED, locale: "en-US" });
    expect(getButton()?.textContent).toContain("Compress");
    expect(getTooltip()).toBe("Send /compact to compress the current context");
  });

  it("点击先收起面板，并发送 /compact", () => {
    const { onSendCompressionCommand } = renderPanel({
      compactAvailability: ALLOWED,
    });
    openPanel();

    fireEvent.click(getButton()!);

    expect(onSendCompressionCommand).toHaveBeenCalledOnce();
    expect(onSendCompressionCommand).toHaveBeenCalledWith("/compact");
    expect(mocks.contextProps.open).toBe(false);
  });

  it("压缩进行中按钮禁用，提示已有压缩任务，点击不派发", () => {
    const { onSendCompressionCommand } = renderPanel({
      compactAvailability: COMPACTING,
    });
    openPanel();

    expect(getButton()?.hasAttribute("disabled")).toBe(true);
    expect(getTooltip()).toBe("已有压缩任务正在运行或排队。");
    fireEvent.click(getButton()!);

    expect(onSendCompressionCommand).not.toHaveBeenCalled();
  });

  it("composer 禁用时按钮禁用，点击不派发", () => {
    const { onSendCompressionCommand } = renderPanel({
      compactAvailability: ALLOWED,
      compressionDisabled: true,
    });

    expect(getButton()?.hasAttribute("disabled")).toBe(true);
    fireEvent.click(getButton()!);

    expect(onSendCompressionCommand).not.toHaveBeenCalled();
  });

  it.each([
    ["draft 阶段没有可压缩上下文", { compactAvailability: DRAFT }],
    ["没有投影", { compactAvailability: null }],
    ["usage 不可渲染", { compactAvailability: ALLOWED, used: 0 }],
  ])("%s 时不渲染按钮", (_name, options) => {
    renderPanel(options);
    expect(getButton()).toBeNull();
  });

  it("未提供派发 handler 时不渲染按钮", () => {
    render(
      createElement(ChatContextUsage, {
        taskUsage: { used: 80_000, size: 200_000 },
        selectedProvider: ZCODE_AGENT_PROVIDER,
        intl: createTestIntl("zh-CN"),
        locale: "zh-CN",
        compactAvailability: ALLOWED,
      }),
    );
    expect(getButton()).toBeNull();
  });
});
