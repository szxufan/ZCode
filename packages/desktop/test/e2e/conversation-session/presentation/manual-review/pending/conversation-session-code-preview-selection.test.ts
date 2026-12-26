import { getUpstreamRequestEvidence } from "#e2e/helpers/conversation-session-network";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  TID_WORKSPACE_FILE_TREE_ROW,
  TID_V4_COMPOSER_INPUT,
  TID_V4_SESSION_PANE,
  testId,
} from "@zcode/shared/test-ids";
import { clearAppData, DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import { resolveE2ERuntimePath } from "#e2e/helpers/e2e-runtime-paths";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";
import { openProjectFileTree } from "#e2e/helpers/project-sidebar";
import {
  dragCodePreviewGutterLines,
  selectCodePreviewRange,
  selectCodePreviewText,
} from "#e2e/helpers/conversation-selection-comment";

const filePath = resolveE2ERuntimePath("code-preview-selection", "notes.txt");
const markerA = "E2E_CODE_PREVIEW_SELECTED_A";
const markerB = "E2E_CODE_PREVIEW_SELECTED_B";
// 行号从 1 起：第 2 行 markerA、第 4 行 markerB，跨行选区为 2-4 行。
const fileBody = `line one\n${markerA}\nline three\n${markerB}\n`;

// 修复原因：文件树行 test id 含绝对路径；Windows 反斜杠在 CSS 属性值里是转义符，
// 未转义时 `\U`、`\.` 等被吞掉，选择器匹配不到真实存在的行。
function fileTreeRowSelector(path: string) {
  const value = testId(TID_WORKSPACE_FILE_TREE_ROW, path)
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"');
  return `[data-testid="${value}"]`;
}

async function openCodePreviewFile() {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, fileBody, "utf8");
  // 项目行的操作按真实 hover 挂载；helper 内部先 hover 项目行再点击文件树按钮。
  await openProjectFileTree(DEFAULT_WORKSPACE, {
    timeoutMsg: "Workspace file tree action did not mount after hover",
  });
  // 文件树会将单子目录链压缩为一行，入口使用压缩后的最深目录。
  for (const path of [dirname(filePath), filePath]) {
    const row = await $(fileTreeRowSelector(path));
    await row.waitForDisplayed({ timeout: 15000 });
    await row.click();
  }
  const preview = await $("[data-code-preview-content]");
  await preview.waitForDisplayed({ timeout: 15000 });
}

function parseConversationQuotes(content: string) {
  return Array.from(
    content.matchAll(/<conversation_quote>\n([^]*?)\n<\/conversation_quote>/g),
    (match) => JSON.parse(match[1]!) as unknown,
  );
}

describe("Code preview selection", () => {
  after(async () => {
    await rm(dirname(filePath), { recursive: true, force: true });
    await clearAppData();
  });
  it("CPS01/02/03: 文本视图划选加入草稿，带行号区间、去重且不自动发送", async function () {
    this.timeout(120000);
    await prepareV4ConversationE2E();
    await openCodePreviewFile();
    const paneId = testId(TID_V4_SESSION_PANE, "workspace-main");
    await browser.execute(
      (paneTestId: string, inputTestId: string) => {
        const input = document.querySelector(
          `[data-testid="${paneTestId}"] [data-testid="${inputTestId}"]`,
        ) as HTMLElement & { __zcodeLexicalInputE2E?: { setText: (text: string) => void } };
        if (!input?.__zcodeLexicalInputE2E) throw new Error("Composer bridge missing");
        input.__zcodeLexicalInputE2E.setText("E2E_CODE_DRAFT_KEEP");
      },
      paneId,
      TID_V4_COMPOSER_INPUT,
    );
    // 单行选区（第 2 行）：添加后 chip 为 1 条。
    const single = await selectCodePreviewText(markerA);
    expect(single.lineStart).toBe(2);
    expect(single.lineEnd).toBe(2);
    const action = await $('[data-conversation-selection-action="add-to-task"]');
    await action.waitForDisplayed({ timeout: 5000 });
    await action.click();
    const chip = await $(
      `[data-testid="${paneId}"] [data-conversation-selection-reference-count="1"]`,
    );
    await chip.waitForDisplayed();
    expect(await chip.getText()).toContain("notes.txt");
    // 跨行选区（第 2-4 行）：不同行号区间不去重，chip 变 2 条。
    const range = await selectCodePreviewRange(markerA, markerB);
    expect(range.lineStart).toBe(2);
    expect(range.lineEnd).toBe(4);
    const addAction = await $('[data-conversation-selection-action="add-to-task"]');
    await addAction.waitForDisplayed({ timeout: 5000 });
    await addAction.click();
    const chipTwo = await $(
      `[data-testid="${paneId}"] [data-conversation-selection-reference-count="2"]`,
    );
    await chipTwo.waitForDisplayed();
    // 同一跨行选区重复添加：同源同文同行号去重，条数保持 2（条数在 chip 属性值里，不是元素个数）。
    await selectCodePreviewRange(markerA, markerB);
    const addActionAgain = await $('[data-conversation-selection-action="add-to-task"]');
    await addActionAgain.waitForDisplayed({ timeout: 5000 });
    await addActionAgain.click();
    const chipAfterDuplicate = await $(
      `[data-testid="${paneId}"] [data-conversation-selection-reference-count]`,
    );
    await browser.waitUntil(
      async () =>
        (await chipAfterDuplicate.getAttribute("data-conversation-selection-reference-count")) ===
        "2",
      { timeout: 5000, timeoutMsg: "同行号选区没有被去重" },
    );
    // 草稿保留、不自动发送。
    const state = await browser.execute(
      (paneTestId: string, inputTestId: string) => {
        const pane = document.querySelector(`[data-testid="${paneTestId}"]`)!;
        const input = pane.querySelector(`[data-testid="${inputTestId}"]`) as HTMLElement & {
          __zcodeLexicalInputE2E?: { getText: () => string };
        };
        return {
          session: pane.getAttribute("data-session-id"),
          text: input.__zcodeLexicalInputE2E?.getText(),
        };
      },
      paneId,
      TID_V4_COMPOSER_INPUT,
    );
    expect(state).toEqual({ session: "draft", text: "E2E_CODE_DRAFT_KEEP" });
    if (process.env.ZCODE_E2E_ARTIFACT_DIR) {
      await browser.saveScreenshot(
        join(process.env.ZCODE_E2E_ARTIFACT_DIR, "code-preview-selection-composer.png"),
      );
    }
    // 发送并断言模型边界收到的引用带 path/行号区间/text（对齐 MPS09 的精确载荷断言）。
    await sendV4Prompt("E2E_CODE_PREVIEW_PARENT Reply with a short acknowledgment.");
    await waitForV4TimelineContaining("E2E_CODE_PREVIEW_READY", 30000);
    const evidence = await getUpstreamRequestEvidence({
      lastUserMessageIncludes: ["E2E_CODE_PREVIEW_PARENT", "<conversation_quote>"],
      excludes: ["Generate a concise title", "CRITICAL: Respond with TEXT ONLY"],
    });
    expect(evidence.length).toBeGreaterThan(0);
    for (const record of evidence) {
      const { messages } = record.requestJson as {
        messages: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>;
      };
      const selections = messages
        .filter((message) => message.role === "user")
        .flatMap((message) =>
          typeof message.content === "string"
            ? [message.content]
            : message.content
                .filter((block) => block.type === "text")
                .map((block) => block.text ?? ""),
        )
        .filter((text) => text.includes("E2E_CODE_PREVIEW_PARENT"))
        .flatMap(parseConversationQuotes);
      // selections 按匹配消息分组（每条消息一个 userselect/quote 数组），断言为二维数组。
      expect(selections).toEqual([
        [
          { path: filePath, lineStart: 2, lineEnd: 2, text: markerA },
          { path: filePath, lineStart: 2, lineEnd: 4, text: range.text },
        ],
      ]);
    }
  });
  it("CPS05: 行号槽拖选不弹划词浮层，正文拖选不触发行评论", async function () {
    this.timeout(120000);
    await prepareV4ConversationE2E();
    await openCodePreviewFile();
    // 行号槽真实拖选（行评论手势）：引擎 preventDefault 抑制原生选区，不得弹划词浮层。
    const selected = await dragCodePreviewGutterLines(2, 3);
    expect(selected).toBe("");
    const gutterTooltip = await $("[data-conversation-selection-tooltip]");
    await gutterTooltip.waitForExist({ reverse: true, timeout: 2000 });
    // 正文程序化选区出划词浮层；收起后代码预览的 Shadow DOM 内不得出现行评论草稿 textarea。
    await selectCodePreviewText(markerA);
    const action = await $('[data-conversation-selection-action="add-to-task"]');
    await action.waitForDisplayed({ timeout: 5000 });
    await browser.keys(["Escape"]);
    await action.waitForExist({ reverse: true, timeout: 2000 });
    const draftTextareaCount = await browser.execute(() => {
      const wrapper = document.querySelector("[data-code-preview-content]");
      if (!wrapper) throw new Error("缺少代码预览容器");
      const roots: ParentNode[] = [wrapper];
      const collectShadowRoots = (root: ParentNode) => {
        for (const element of Array.from(root.querySelectorAll("*"))) {
          if (element instanceof HTMLElement && element.shadowRoot) {
            roots.push(element.shadowRoot);
            collectShadowRoots(element.shadowRoot);
          }
        }
      };
      collectShadowRoots(wrapper);
      return roots.reduce((count, root) => count + root.querySelectorAll("textarea").length, 0);
    });
    expect(draftTextareaCount).toBe(0);
  });
});
