// 手动 compact 的面板入口（docs/specs/chat-context-usage-compact-action.md）。
// 证据层：首轮固定回复形成历史 → hover 工具栏上下文圆环打开「上下文容量」面板 → 点击「压缩」
// → onSendCompressionCommand("/compact") → dispatchCommand("compact") → CompactStarted/Completed
// → manual compact success marker。命令链路与 conversation-session-v4-compact.test.ts（slash 入口）
// 完全相同，这里只证明面板按钮入口：按钮发出的是 compact 命令，不经过输入框，也不产生用户行。
import { join } from "node:path";
import {
  TID_CHAT_CONTEXT_USAGE_COMPRESS_BUTTON,
  TID_CHAT_CONTEXT_USAGE_TRIGGER,
} from "@zcode/shared/test-ids";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  assertVisibleV4UserMessagesNotContaining,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForLatestV4CommandAck,
  waitForV4CompactMarker,
  waitForV4ComposerText,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";
import { sel } from "#e2e/helpers/selectors";

describe("上下文容量面板「压缩」按钮", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("首轮完成 → 面板点击「压缩」→ compact 命令被接纳、时间线出现 manual success marker，且不产生 /compact 用户行", async function () {
    this.timeout(180000);
    await prepareV4ConversationE2E();

    // 首轮：形成一段可被压缩的历史
    await sendV4Prompt("E2E_COMPACT_PANEL_BUTTON_SEED 请回复种子");
    await waitForV4TimelineContaining("COMPACT_PANEL_BUTTON_SEED_OK", 45000);
    await waitForV4Pane(
      (s) => !s.canStop && s.sessionId !== "draft" && s.sessionId !== null,
      "首轮没有回到空闲态",
      45000,
    );

    // hover 上下文圆环打开面板（与 background-notification-usage 的读取方式一致）。
    await $(sel(TID_CHAT_CONTEXT_USAGE_TRIGGER)).moveTo();
    // 按钮只在 availability.compact 允许时渲染；真实指针链点击，保持 Radix HoverCard 的打开语义。
    const compactButton = $(sel(TID_CHAT_CONTEXT_USAGE_COMPRESS_BUTTON));
    await compactButton.waitForClickable({
      timeout: 10000,
      timeoutMsg: "上下文容量面板没有出现「压缩」按钮",
    });
    // 面板打开后的截图只作为人工验收的视觉证据（Artifact 层），不参与通过判定。
    if (process.env.ZCODE_E2E_ARTIFACT_DIR) {
      await browser.saveScreenshot(
        join(process.env.ZCODE_E2E_ARTIFACT_DIR, "compact-panel-button.png"),
      );
    }
    await compactButton.click();

    // 按钮入口必须走 v4 compact 命令，而不是把 "/compact" 当成普通消息发送。
    const ack = await waitForLatestV4CommandAck("compact", 30000, "accepted");
    expect(ack.status).toBe("accepted");

    // v4 投影产出结构化 marker；文案会随 locale 改变，不参与定位。
    await waitForV4CompactMarker(
      { origin: "manual", status: "success" },
      90000,
    );

    // 面板按钮不经过输入框：草稿保持为空，/compact 不产生用户消息行。
    await waitForV4ComposerText("", "点击「压缩」后输入框草稿被改写");
    await assertVisibleV4UserMessagesNotContaining("/compact");
  });
});
