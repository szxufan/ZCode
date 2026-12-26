// @vitest-environment jsdom
import { createElement, useEffect, useRef, type ReactNode, type RefObject } from "react";
import { cleanup, render } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { CodeSelectionTooltip } from "@/v4/CodeSelectionTooltip.js";
import { MarkdownSelectionTooltip } from "@/v4/MarkdownSelectionTooltip.js";
import { ConversationSelectionReferenceChip } from "@/v4/composer/ConversationSelectionReferenceChip.js";
import { CodeContent } from "@/previewPaneCodeContent.js";
import { isNodeWithinRoot } from "@/lib/shadowDomTraversal.js";
import {
  appendConversationSelectionReference,
  createConversationSelectionReference,
  getConversationSelectionReferenceScope,
  setConversationSelectionReferenceScope,
  type CodeSelectionReference,
  type MarkdownSelectionTarget,
} from "@/lib/conversationSelectionReference.js";
import type { CodePreviewSettings } from "@/lib/codePreviewSettings.js";

// 说明：jsdom 的 Selection 无法持有端点在 shadow root 内的 Range（addRange 被静默丢弃），
// 因此组件级用例用与 @pierre/diffs 同构的 light DOM 行结构（[data-line] 行元素）驱动；
// 跨 shadow 边界的归属判断由下方 isNodeWithinRoot 纯函数用例覆盖，真实 shadow 选区
// 由桌面 E2E（Chromium）的 selectCodePreviewRange 覆盖。
vi.mock("@/components/ui/code-viewer.js", () => ({
  CodeViewer: function MockCodeViewer({ code }: { code: string }) {
    const hostRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      const rows = code
        .split("\n")
        .map((line, index) => `<div data-line="${index + 1}"><span>${line || " "}</span></div>`)
        .join("");
      host.innerHTML = `<div data-code>${rows}</div>`;
    }, [code]);
    return createElement("div", { ref: hostRef, "data-code-viewer-stub": "true" });
  },
}));

vi.mock("@/components/ai-elements/mermaid-block.js", () => ({
  MermaidBlock: () => createElement("div", { "data-mermaid-stub": "true" }),
}));

// chip 详情在 HoverCard 浮层里按需挂载；单测直接渲染 children 验证详情文本，不依赖 hover 行为。
vi.mock("@/v4/composer/ContextAttachmentPill.js", () => ({
  ContextAttachmentPill: ({ children }: { children: ReactNode }) =>
    createElement("div", { "data-attachment-pill-stub": "true" }, children),
}));

// jsdom 的 Range 没有 bounding box 实现；选区浮层的合法性检查要求非零矩形。
const STUB_RECT = {
  x: 100,
  y: 100,
  left: 100,
  top: 100,
  right: 140,
  bottom: 112,
  width: 40,
  height: 12,
  toJSON: () => ({}),
} as DOMRect;

const CODE_SETTINGS: CodePreviewSettings = {
  lightTheme: "github-light",
  darkTheme: "github-dark",
  showLineNumbers: true,
  wrapLongLines: false,
  fontSizePx: 12,
};

const DRAFT_TARGET: MarkdownSelectionTarget = { sessionId: null, workspaceKey: "ws-code-sel" };

function scopeReferences() {
  return getConversationSelectionReferenceScope(null, "ws-code-sel");
}

function renderWithIntl(node: ReactNode) {
  return render(createElement(ZCodeIntlProvider, { initialLocale: "en-US" }, node));
}

/** 选中 root 内包含 matcher 的文本并合成 mouseup。 */
function selectTextAndMouseUp(root: ParentNode, matcher: string) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node.textContent ?? "").includes(matcher)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    act(() => {
      (node.parentElement ?? root).dispatchEvent(
        new MouseEvent("mouseup", { bubbles: true, composed: true }),
      );
    });
    return;
  }
  throw new Error(`选区文本不存在: ${matcher}`);
}

/** 跨行选区：从 startText 首字选到 endText 末字并合成 mouseup。 */
function selectRangeAndMouseUp(root: ParentNode, startText: string, endText: string) {
  const locate = (matcher: string) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = node.textContent ?? "";
      const offset = value.indexOf(matcher);
      if (offset >= 0) return { node, start: offset, end: offset + matcher.length };
    }
    throw new Error(`选区文本不存在: ${matcher}`);
  };
  const first = locate(startText);
  const last = locate(endText);
  const range = document.createRange();
  range.setStart(first.node, first.start);
  range.setEnd(last.node, last.end);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  act(() => {
    (last.node.parentElement ?? root).dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, composed: true }),
    );
  });
}

async function waitForMenu(visible: boolean) {
  await vi.waitFor(
    () => {
      expect(Boolean(document.querySelector("[data-conversation-selection-tooltip]"))).toBe(
        visible,
      );
    },
    { timeout: 2000 },
  );
}

async function clickAddToTask() {
  const button = document.querySelector<HTMLButtonElement>(
    '[data-conversation-selection-action="add-to-task"]',
  );
  expect(button).toBeTruthy();
  act(() => button!.click());
}

function stubRangeRect() {
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    value: () => STUB_RECT,
    configurable: true,
  });
}

describe("isNodeWithinRoot（跨 open Shadow DOM 归属判断）", () => {
  it("普通 DOM 与 shadow 内部节点都算在根内，根外节点不算", () => {
    const root = document.createElement("div");
    const plain = document.createElement("span");
    root.append(plain);
    const host = document.createElement("div");
    root.append(host);
    const shadow = host.attachShadow({ mode: "open" });
    const inner = document.createElement("span");
    shadow.append(inner);
    const outside = document.createElement("span");
    document.body.append(root, outside);
    expect(isNodeWithinRoot(plain, root)).toBe(true);
    expect(isNodeWithinRoot(inner, root)).toBe(true);
    expect(isNodeWithinRoot(host, root)).toBe(true);
    expect(isNodeWithinRoot(outside, root)).toBe(false);
  });
});

describe("CodeSelectionTooltip（文本/代码视图划词）", () => {
  beforeAll(stubRangeRect);
  afterEach(() => {
    cleanup();
    window.getSelection()?.removeAllRanges();
    setConversationSelectionReferenceScope(null, "ws-code-sel", []);
  });

  function renderTooltip(root: HTMLElement) {
    const rootRef: RefObject<HTMLDivElement | null> = { current: root };
    renderWithIntl(
      createElement(CodeSelectionTooltip, {
        scopeKey: {},
        rootRef,
        sourceKey: "/tmp/notes.txt",
        sourceTitle: "/tmp/notes.txt",
        sourcePath: "/tmp/notes.txt",
        target: DRAFT_TARGET,
      }),
    );
  }

  it("跨行选区生成带行号区间的 code 引用并进入 draft scope", async () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<div data-line="2"><span>MARKER_A</span></div><div data-line="3"><span>middle</span></div><div data-line="4"><span>MARKER_B</span></div>';
    document.body.append(root);
    renderTooltip(root);
    selectRangeAndMouseUp(root, "MARKER_A", "MARKER_B");
    await waitForMenu(true);
    await clickAddToTask();
    const references = scopeReferences();
    expect(references).toHaveLength(1);
    expect(references[0]).toMatchObject({
      contentType: "code",
      path: "/tmp/notes.txt",
      lineStart: 2,
      lineEnd: 4,
      text: "MARKER_AmiddleMARKER_B",
    });
  });

  it("端点在行评论草稿 textarea 内不弹浮层", async () => {
    const root = document.createElement("div");
    root.innerHTML = '<div data-line="1"><textarea>comment draft</textarea></div>';
    document.body.append(root);
    renderTooltip(root);
    selectTextAndMouseUp(root, "comment draft");
    await vi.waitFor(
      () => {
        expect(document.querySelector("[data-conversation-selection-tooltip]")).toBeNull();
      },
      { timeout: 500 },
    );
  });

  it("端点解析不到 data-line 时引用退化为不带行号", async () => {
    const root = document.createElement("div");
    root.innerHTML = "<div><span>NO_LINE_MARKER</span></div>";
    document.body.append(root);
    renderTooltip(root);
    selectTextAndMouseUp(root, "NO_LINE_MARKER");
    await waitForMenu(true);
    await clickAddToTask();
    const references = scopeReferences();
    expect(references).toHaveLength(1);
    expect(references[0]).toMatchObject({ contentType: "code", path: "/tmp/notes.txt" });
    expect("lineStart" in references[0]!).toBe(false);
  });
});

describe("CodeContent 挂载与范围排除", () => {
  beforeAll(stubRangeRect);
  afterEach(() => {
    cleanup();
    window.getSelection()?.removeAllRanges();
    setConversationSelectionReferenceScope(null, "ws-code-sel", []);
  });

  it("代码文件正文划词出浮层，引用带行号", async () => {
    renderWithIntl(
      createElement(CodeContent, {
        code: "alpha\nMARKER_A\nbeta",
        language: "plaintext",
        codePreviewSettings: CODE_SETTINGS,
        codeTheme: "github-light",
        wrapLongLines: false,
        selectionTarget: DRAFT_TARGET,
        sourceKey: "/tmp/notes.txt",
        sourceTitle: "/tmp/notes.txt",
        sourcePath: "/tmp/notes.txt",
      }),
    );
    const wrapper = document.querySelector("[data-code-preview-content]");
    expect(wrapper).toBeTruthy();
    selectTextAndMouseUp(wrapper as ParentNode, "MARKER_A");
    await waitForMenu(true);
    await clickAddToTask();
    expect(scopeReferences()[0]).toMatchObject({
      contentType: "code",
      lineStart: 2,
      lineEnd: 2,
    });
  });

  it("firstLineNumber 非 1 时引用行号按文件行号偏移", async () => {
    renderWithIntl(
      createElement(CodeContent, {
        code: "alpha\nMARKER_A\nbeta",
        language: "plaintext",
        codePreviewSettings: CODE_SETTINGS,
        codeTheme: "github-light",
        wrapLongLines: false,
        firstLineNumber: 10,
        selectionTarget: DRAFT_TARGET,
        sourceKey: "/tmp/notes.txt",
        sourceTitle: "/tmp/notes.txt",
        sourcePath: "/tmp/notes.txt",
      }),
    );
    const wrapper = document.querySelector("[data-code-preview-content]");
    expect(wrapper).toBeTruthy();
    selectTextAndMouseUp(wrapper as ParentNode, "MARKER_A");
    await waitForMenu(true);
    await clickAddToTask();
    expect(scopeReferences()[0]).toMatchObject({
      contentType: "code",
      lineStart: 11,
      lineEnd: 11,
    });
  });

  it("未提供 selectionTarget 时不挂浮层", async () => {
    renderWithIntl(
      createElement(CodeContent, {
        code: "alpha\nMARKER_A\nbeta",
        language: "plaintext",
        codePreviewSettings: CODE_SETTINGS,
        codeTheme: "github-light",
        wrapLongLines: false,
        sourceKey: "/tmp/notes.txt",
      }),
    );
    const wrapper = document.querySelector("[data-code-preview-content]") as ParentNode;
    selectTextAndMouseUp(wrapper, "MARKER_A");
    await vi.waitFor(
      () => {
        expect(document.querySelector("[data-conversation-selection-tooltip]")).toBeNull();
      },
      { timeout: 500 },
    );
  });

  it("mermaid 图形视图不提供划词浮层", async () => {
    renderWithIntl(
      createElement(CodeContent, {
        code: "graph TD\nMARKER_A --> B",
        language: "mermaid",
        codePreviewSettings: CODE_SETTINGS,
        codeTheme: "github-light",
        wrapLongLines: false,
        selectionTarget: DRAFT_TARGET,
        sourceKey: "/tmp/flow.mmd",
        sourceTitle: "/tmp/flow.mmd",
        sourcePath: "/tmp/flow.mmd",
      }),
    );
    expect(document.querySelector("[data-code-preview-content]")).toBeNull();
    selectTextAndMouseUp(document.body, "MARKER_A");
    await vi.waitFor(
      () => {
        expect(document.querySelector("[data-conversation-selection-tooltip]")).toBeNull();
      },
      { timeout: 500 },
    );
  });
});

describe("MarkdownSelectionTooltip 回归", () => {
  beforeAll(stubRangeRect);
  afterEach(() => {
    cleanup();
    window.getSelection()?.removeAllRanges();
  });

  it("普通正文划词出浮层", async () => {
    const root = document.createElement("div");
    const paragraph = document.createElement("p");
    paragraph.textContent = "MARKER_PLAIN";
    root.append(paragraph);
    document.body.append(root);
    const rootRef: RefObject<HTMLDivElement | null> = { current: root };
    renderWithIntl(
      createElement(MarkdownSelectionTooltip, {
        scopeKey: {},
        rootRef,
        sourceKey: "/tmp/doc.md",
        sourceTitle: "/tmp/doc.md",
        sourcePath: "/tmp/doc.md",
        target: DRAFT_TARGET,
      }),
    );
    selectTextAndMouseUp(root, "MARKER_PLAIN");
    await waitForMenu(true);
  });
});

describe("ConversationSelectionReferenceChip 的代码引用详情", () => {
  afterEach(() => {
    cleanup();
  });

  function codeReference(overrides: Partial<CodeSelectionReference> = {}) {
    return createConversationSelectionReference({
      contentType: "code",
      sourceKey: "/tmp/notes.txt",
      sourceTitle: "/tmp/notes.txt",
      path: "/tmp/notes.txt",
      lineStart: 2,
      lineEnd: 4,
      text: "SELECTED",
      ...overrides,
    });
  }

  it("有路径时显示 路径:起-止行，无行号时显示纯路径", () => {
    const withLines = renderWithIntl(
      createElement(ConversationSelectionReferenceChip, { references: [codeReference()] }),
    );
    expect(withLines.container.textContent).toContain("/tmp/notes.txt:2-4");
    withLines.unmount();

    const withoutLines = renderWithIntl(
      createElement(ConversationSelectionReferenceChip, {
        references: [codeReference({ lineStart: undefined, lineEnd: undefined })],
      }),
    );
    expect(withoutLines.container.textContent).toContain("/tmp/notes.txt");
    expect(withoutLines.container.textContent).not.toContain("/tmp/notes.txt:");
  });

  it("无路径时显示 sourceTitle:起-止行", () => {
    const { container } = renderWithIntl(
      createElement(ConversationSelectionReferenceChip, {
        references: [codeReference({ path: undefined, sourceTitle: "notes.txt" })],
      }),
    );
    expect(container.textContent).toContain("notes.txt:2-4");
  });
});

describe("code 引用去重（同行号才去重）", () => {
  afterEach(() => {
    setConversationSelectionReferenceScope(null, "ws-code-sel", []);
  });

  it("同源同文同行号去重，不同行号不去重", () => {
    const make = (lineStart: number, lineEnd: number) =>
      createConversationSelectionReference({
        contentType: "code",
        sourceKey: "/tmp/notes.txt",
        sourceTitle: "/tmp/notes.txt",
        path: "/tmp/notes.txt",
        lineStart,
        lineEnd,
        text: "same text",
      });
    const first = appendConversationSelectionReference([], make(2, 2));
    expect(first.ok && first.duplicate).toBe(false);
    const duplicate = appendConversationSelectionReference(
      first.ok ? first.references : [],
      make(2, 2),
    );
    expect(duplicate.ok && duplicate.duplicate).toBe(true);
    const differentLines = appendConversationSelectionReference(
      first.ok ? first.references : [],
      make(2, 4),
    );
    expect(differentLines.ok && differentLines.duplicate).toBe(false);
    expect(differentLines.ok ? differentLines.references : []).toHaveLength(2);
  });
});
