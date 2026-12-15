import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import {
  TID_PREVIEW_PANE,
  TID_WORKSPACE_FILE_TREE_PANEL,
  TID_WORKSPACE_FILE_TREE_ROW,
  testId,
} from "@zcode/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  waitForDefaultWorkspaceReady,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { openProjectFileTree } from "#e2e/helpers/project-sidebar";

/**
 * 预览面板文件变更自动刷新：文件在预览里打开期间，磁盘上一有变化就自动更新，不需要重新点击文件。
 * spec：docs/ui/preview-pane.md「文件变更自动刷新」。
 *
 * 打开文件后才改写真实文件：前六项之后不点击任何 UI，后两项进入面板内的编辑会话（保存、退出、外部修改提示）。
 * 文件树搜索复用已建立的工作区文件索引，之后新建的文件不保证立即出现在搜索结果里，
 * 所以所有文件都在首次打开文件树前写好。
 */
const CASE_ROOT = join(DEFAULT_WORKSPACE, "E2E_PREVIEW_AUTO_REFRESH");
const TEXT_FILE_NAME = "e2e_auto_refresh_text.txt";
const IMAGE_FILE_NAME = "e2e_auto_refresh_image.png";
const MARKDOWN_FILE_NAME = "e2e_auto_refresh_notes.md";
const PDF_FILE_NAME = "e2e_auto_refresh_doc.pdf";
const TEXT_FILE = join(CASE_ROOT, TEXT_FILE_NAME);
const IMAGE_FILE = join(CASE_ROOT, IMAGE_FILE_NAME);
const MARKDOWN_FILE = join(CASE_ROOT, MARKDOWN_FILE_NAME);
const PDF_FILE = join(CASE_ROOT, PDF_FILE_NAME);
const MARKDOWN_TITLE_PREFIX = "E2E_AUTO_REFRESH_TITLE_";
const MARKDOWN_PARAGRAPH_COUNT = 60;
const REFRESH_TIMEOUT_MS = 15_000;
const SCROLL_TOLERANCE_PX = 2;
const INITIAL_LINE_COUNT = 300;
const REWRITTEN_LINE_COUNT = 350;
const APPENDED_LINE_COUNT = 400;
const RECREATED_LINE_COUNT = 320;
const SAVED_MARKER = "E2E_EDIT_SAVED_MARKER";
const DRAFT_MARKER = "E2E_EDIT_DRAFT_MARKER";
const EXTERNAL_LINE = "v5 line 0321 external write while editing";
/** 预览顶栏与编辑器工具栏的按钮按文案查找，同时匹配中英文。 */
const EDIT_ENTER_LABELS = ["编辑", "Edit"];
const EDIT_EXIT_LABELS = ["退出编辑", "Exit edit"];
const EDIT_RELOAD_LABELS = ["从磁盘重新加载", "Reload from disk"];
const EDIT_EXTERNAL_CHANGED_PATTERN = /文件已被外部修改|modified externally/;
/** WebDriver 按键编码：macOS 上保存与跳到文末用 Cmd，其余平台用 Ctrl；\uE000 释放修饰键。 */
const MODIFIER_KEY = process.platform === "darwin" ? "\uE03D" : "\uE009";
const END_KEY = "\uE010";
const RELEASE_KEYS = "\uE000";

interface CodeLinesSnapshot {
  /** 代码视图的滚动容器是否存在；文件缺失等状态下预览只剩一行提示。 */
  hasContainer: boolean;
  count: number;
  firstText: string;
  lastText: string;
  scrollTop: number;
}

const NO_CODE_LINES: CodeLinesSnapshot = {
  hasContainer: false,
  count: 0,
  firstText: "",
  lastText: "",
  scrollTop: 0,
};

/** 每行带轮次标记：改写后从预览的第 1 行就能读出新内容是否已显示。 */
function buildTextContent(round: string, lineCount: number): string {
  const lines = Array.from(
    { length: lineCount },
    (_, index) => `${round} line ${String(index + 1).padStart(4, "0")} auto refresh sample`,
  );
  return `${lines.join("\n")}\n`;
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, checksum]);
}

/** 纯色 PNG，不依赖测试机上的图片工具；尺寸由预览里 <img> 的 naturalWidth 读出。 */
function buildSolidPng(width: number, height: number, rgb: readonly [number, number, number]) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 位深
  header[9] = 2; // 颜色类型：真彩色
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 3] = rgb[0];
    row[2 + x * 3] = rgb[1];
    row[3 + x * 3] = rgb[2];
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** 正文足够长，预览需要滚动；两次改写的正文完全相同、只有标题变，滚动位置才有可比性。 */
function buildMarkdownContent(titleMarker: string): string {
  const paragraphs = Array.from({ length: MARKDOWN_PARAGRAPH_COUNT }, (_, index) =>
    `段落 ${String(index + 1).padStart(3, "0")}：auto refresh sample body，滚动位置保持验证。`.repeat(
      2,
    ),
  );
  return `# ${MARKDOWN_TITLE_PREFIX}${titleMarker}\n\n${paragraphs.join("\n\n")}\n`;
}

/** N 页空白页的最小合法 PDF，不依赖测试机上的 PDF 工具；页数从预览工具栏的「/ N」读出。 */
function buildBlankPdf(pageCount: number): Buffer {
  const pageObjects = Array.from(
    { length: pageCount },
    () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>",
  );
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pageObjects.map((_, index) => `${index + 3} 0 R`).join(" ")}] /Count ${pageCount} >>`,
    ...pageObjects,
  ];
  // 全部是 ASCII，字符串长度即字节偏移。
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

describe("预览面板文件变更自动刷新 E2E", () => {
  before(async () => {
    await rm(CASE_ROOT, { recursive: true, force: true });
    await mkdir(CASE_ROOT, { recursive: true });
    await writeFile(TEXT_FILE, buildTextContent("v1", INITIAL_LINE_COUNT), "utf-8");
    await writeFile(IMAGE_FILE, buildSolidPng(1, 1, [200, 40, 40]));
    await writeFile(MARKDOWN_FILE, buildMarkdownContent("V1"), "utf-8");
    await writeFile(PDF_FILE, buildBlankPdf(1));
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
    await rm(CASE_ROOT, { recursive: true, force: true });
  });

  it("文本文件被改写后，预览自动显示新内容", async function () {
    this.timeout(240000);
    await waitForDefaultWorkspaceReady(30000);
    await openWorkspaceFile(TEXT_FILE, TEXT_FILE_NAME);
    const opened = await waitForCodeLineCount(INITIAL_LINE_COUNT);
    expect(opened.firstText).toContain("v1 line 0001");

    await writeFile(TEXT_FILE, buildTextContent("v2", REWRITTEN_LINE_COUNT), "utf-8");
    const refreshed = await waitForCodeLineCount(REWRITTEN_LINE_COUNT);
    expect(refreshed.firstText).toContain("v2 line 0001");
    expect(refreshed.lastText).toContain("v2 line 0350");
  });

  it("只在文件末尾追加内容时，预览保留滚动位置", async function () {
    this.timeout(240000);
    await openWorkspaceFile(TEXT_FILE, TEXT_FILE_NAME);
    await waitForCodeLineCount(REWRITTEN_LINE_COUNT);
    const scrollTop = await scrollPreviewToMiddle();

    const current = await readFile(TEXT_FILE, "utf-8");
    const appended = buildTextContent("v3", APPENDED_LINE_COUNT - REWRITTEN_LINE_COUNT).trimEnd();
    await writeFile(TEXT_FILE, `${current}${appended}\n`, "utf-8");
    const refreshed = await waitForCodeLineCount(APPENDED_LINE_COUNT);
    expect(refreshed.firstText).toContain("v2 line 0001");
    expect(refreshed.lastText).toContain("v3 line 0050");

    await waitForRestoredScrollTop(
      async () => (await readCodeLines()).scrollTop,
      scrollTop,
      "代码视图",
    );
  });

  it("文件被删除后显示文件缺失，重新写入后自动回显", async function () {
    this.timeout(240000);
    await openWorkspaceFile(TEXT_FILE, TEXT_FILE_NAME);
    await waitForCodeLineCount(APPENDED_LINE_COUNT);

    await rm(TEXT_FILE);
    await browser.waitUntil(
      async () => {
        const snapshot = await readCodeLines();
        return (
          !snapshot.hasContainer && /文件不存在|does not exist/.test(await readVisiblePaneText())
        );
      },
      { timeout: REFRESH_TIMEOUT_MS, timeoutMsg: "文件被删除后，预览没有显示文件缺失文案" },
    );

    await writeFile(TEXT_FILE, buildTextContent("v4", RECREATED_LINE_COUNT), "utf-8");
    const restored = await waitForCodeLineCount(RECREATED_LINE_COUNT);
    expect(restored.firstText).toContain("v4 line 0001");
  });

  it("图片被覆盖后，预览显示新图片", async function () {
    this.timeout(240000);
    await openWorkspaceFile(IMAGE_FILE, IMAGE_FILE_NAME);
    await browser.waitUntil(async () => (await readPreviewImageWidth()) === 1, {
      timeout: REFRESH_TIMEOUT_MS,
      timeoutMsg: "图片打开后预览没有显示 1×1 图片",
    });

    await writeFile(IMAGE_FILE, buildSolidPng(2, 2, [40, 40, 200]));
    await browser.waitUntil(async () => (await readPreviewImageWidth()) === 2, {
      timeout: REFRESH_TIMEOUT_MS,
      timeoutMsg: "图片被覆盖后，预览没有自动显示 2×2 图片",
    });
  });

  it("Markdown 渲染预览在文件被改写后显示新标题，并保留滚动位置", async function () {
    this.timeout(240000);
    await openWorkspaceFile(MARKDOWN_FILE, MARKDOWN_FILE_NAME);
    await browser.waitUntil(
      async () => (await readMarkdownHeading())?.includes(`${MARKDOWN_TITLE_PREFIX}V1`),
      {
        timeout: REFRESH_TIMEOUT_MS,
        timeoutMsg: "Markdown 打开后渲染预览没有显示初始标题",
      },
    );
    const scrollTop = await scrollMarkdownPreviewToMiddle();

    await writeFile(MARKDOWN_FILE, buildMarkdownContent("V2"), "utf-8");
    await browser.waitUntil(
      async () => (await readMarkdownHeading())?.includes(`${MARKDOWN_TITLE_PREFIX}V2`),
      {
        timeout: REFRESH_TIMEOUT_MS,
        timeoutMsg: "Markdown 被改写后，渲染预览没有自动显示新标题",
      },
    );
    await waitForRestoredScrollTop(readMarkdownScrollTop, scrollTop, "Markdown 渲染预览");
  });

  it("PDF 被覆盖后，预览重新加载新文档", async function () {
    this.timeout(240000);
    await openWorkspaceFile(PDF_FILE, PDF_FILE_NAME);
    await waitForPdfPageTotal(1, "PDF 打开后预览没有显示 1 页");

    await writeFile(PDF_FILE, buildBlankPdf(2));
    await waitForPdfPageTotal(2, "PDF 被覆盖后，预览没有自动重新加载为 2 页");
  });

  it("[edit-session] 面板内编辑保存并退出后，只读预览显示保存后的内容", async function () {
    this.timeout(240000);
    await waitForDefaultWorkspaceReady(30000);
    // 先把文件写成已知内容：不依赖前面用例留下的状态，这两项可以单独用 Mocha grep 复跑。
    await writeFile(TEXT_FILE, buildTextContent("v4", RECREATED_LINE_COUNT), "utf-8");
    await openWorkspaceFile(TEXT_FILE, TEXT_FILE_NAME);
    await waitForCodeLineCount(RECREATED_LINE_COUNT);

    await clickVisibleFileManagerButton(EDIT_ENTER_LABELS);
    await waitForEditor(true, "点击「编辑」后没有进入编辑态");
    await typeAtDocumentEnd(` ${SAVED_MARKER}`);
    await browser.keys([MODIFIER_KEY, "s", RELEASE_KEYS]);
    await browser.waitUntil(
      async () => (await readFile(TEXT_FILE, "utf-8")).includes(SAVED_MARKER),
      {
        timeout: REFRESH_TIMEOUT_MS,
        timeoutMsg: "保存后文件没有写入磁盘",
      },
    );
    await clickVisibleFileManagerButton(EDIT_EXIT_LABELS);
    await waitForEditor(false, "点击「退出编辑」后没有回到只读预览");

    // 保存触发的目录监听事件让只读快照重读；不依赖它相对退出时机的先后，等它落到视图上。
    await browser.waitUntil(
      async () =>
        (await readCodeLines()).hasContainer &&
        (await readCodeLines()).lastText.includes(SAVED_MARKER),
      {
        timeout: REFRESH_TIMEOUT_MS,
        timeoutMsg: "退出编辑后，只读预览没有显示保存后的内容",
      },
    );
  });

  it("[edit-session] 编辑期间外部改写同一文件，仍出现外部修改提示", async function () {
    this.timeout(240000);
    // 单独复跑时这是冷启动后的第一个用例，先等默认工作区就绪，否则 15 秒内项目行可能还没出现（与上一项一致）。
    await waitForDefaultWorkspaceReady(30000);
    // 与上一项共用同一个预览标签；先写回已知内容并重新打开，按用例名单独复跑时不依赖上一项留下的编辑态。
    await writeFile(TEXT_FILE, buildTextContent("v4", RECREATED_LINE_COUNT), "utf-8");
    await openWorkspaceFile(TEXT_FILE, TEXT_FILE_NAME);
    await waitForCodeLineCount(RECREATED_LINE_COUNT);
    await clickVisibleFileManagerButton(EDIT_ENTER_LABELS);
    await waitForEditor(true, "点击「编辑」后没有进入编辑态");
    await typeAtDocumentEnd(` ${DRAFT_MARKER}`);

    const current = await readFile(TEXT_FILE, "utf-8");
    await writeFile(TEXT_FILE, `${current}${EXTERNAL_LINE}\n`, "utf-8");
    await browser.waitUntil(
      async () => EDIT_EXTERNAL_CHANGED_PATTERN.test(await readVisiblePaneText()),
      {
        timeout: REFRESH_TIMEOUT_MS,
        timeoutMsg: "编辑期间文件被外部改写，没有出现「文件已被外部修改」提示条",
      },
    );

    // 从磁盘重新加载会丢弃本地改动：编辑会话回到干净状态再退出，不给后续清理留下未保存确认。
    await clickVisibleFileManagerButton(EDIT_RELOAD_LABELS);
    await browser.waitUntil(
      async () => !EDIT_EXTERNAL_CHANGED_PATTERN.test(await readVisiblePaneText()),
      { timeout: REFRESH_TIMEOUT_MS, timeoutMsg: "点击「从磁盘重新加载」后提示条没有消失" },
    );
    await clickVisibleFileManagerButton(EDIT_EXIT_LABELS);
    await waitForEditor(false, "点击「退出编辑」后没有回到只读预览");
  });
});

async function openWorkspaceFileTree() {
  const alreadyOpen = await browser.execute(
    (panelTestId) => Boolean(document.querySelector(`[data-testid="${panelTestId}"]`)),
    TID_WORKSPACE_FILE_TREE_PANEL,
  );
  // 后续用例复用已打开的文件树，workspace 行可能被面板挤出视口，不再重复点击入口。
  if (alreadyOpen) return;
  await openProjectFileTree(DEFAULT_WORKSPACE, {
    timeoutMsg: "没有找到工作区文件树入口",
  });
  await waitForTestIdByDom(TID_WORKSPACE_FILE_TREE_PANEL, {
    timeoutMsg: "文件树面板没有打开",
  });
}

/** 经文件树搜索打开文件。同一个文件再次点击会复用预览标签并重新读取，用例借此从已知状态开始。 */
async function openWorkspaceFile(filePath: string, fileName: string) {
  await openWorkspaceFileTree();
  await typeWorkspaceFileTreeSearch(fileName);
  const rowTestId = testId(TID_WORKSPACE_FILE_TREE_ROW, filePath);
  await browser.waitUntil(
    async () =>
      browser.execute(
        (currentRowTestId) =>
          Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).some(
            (element) => element.dataset.testid === currentRowTestId,
          ),
        rowTestId,
      ),
    { timeout: 30_000, timeoutMsg: `文件树搜索没有显示目标路径: ${filePath}` },
  );
  await browser.waitUntil(
    async () =>
      browser.execute((currentRowTestId) => {
        const row = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
          (element) => element.dataset.testid === currentRowTestId,
        );
        row?.click();
        return Boolean(row);
      }, rowTestId),
    { timeout: 10_000, timeoutMsg: `文件树没有可点击行: ${filePath}` },
  );
  await waitForTestIdByDom(TID_PREVIEW_PANE, {
    timeoutMsg: `点击文件后没有打开 PreviewPane: ${fileName}`,
  });
}

async function typeWorkspaceFileTreeSearch(query: string) {
  await browser.waitUntil(
    async () =>
      browser.execute(
        (panelTestId, nextQuery) => {
          const panel = document.querySelector<HTMLElement>(`[data-testid="${panelTestId}"]`);
          const input = panel?.querySelector<HTMLInputElement>("input");
          if (!input) return false;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
          setter?.call(input, nextQuery);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return true;
        },
        TID_WORKSPACE_FILE_TREE_PANEL,
        query,
      ),
    { timeout: 10_000, timeoutMsg: "文件树搜索框不可输入" },
  );
}

/** 读取当前可见预览面板里的代码行。其它标签的预览仍隐藏挂在 DOM 里，只取有布局的那一个。 */
async function readCodeLines(): Promise<CodeLinesSnapshot> {
  // 回调在浏览器里序列化执行，不能引用 Node 侧的常量（例如 NO_CODE_LINES）。
  return browser.execute((paneTestId) => {
    const noCodeLines = {
      hasContainer: false,
      count: 0,
      firstText: "",
      lastText: "",
      scrollTop: 0,
    };
    const isVisible = (element: Element) => element.getClientRects().length > 0;
    const pane = [...document.querySelectorAll<HTMLElement>(`[data-testid="${paneTestId}"]`)].find(
      isVisible,
    );
    const container = pane?.querySelector<HTMLElement>("div[data-language]");
    if (!container) return noCodeLines;
    const roots: ParentNode[] = [container];
    for (let index = 0; index < roots.length; index += 1) {
      for (const element of roots[index]!.querySelectorAll<HTMLElement>("*")) {
        if (element.shadowRoot) roots.push(element.shadowRoot);
      }
    }
    const codeLines = new Map<number, HTMLElement>();
    for (const root of roots) {
      for (const element of root.querySelectorAll<HTMLElement>("[data-line]")) {
        if (element.hasAttribute("data-column-number")) continue;
        codeLines.set(Number(element.getAttribute("data-line")), element);
      }
    }
    if (codeLines.size === 0) return noCodeLines;
    let maxLine = 0;
    for (const line of codeLines.keys()) maxLine = Math.max(maxLine, line);
    return {
      hasContainer: true,
      count: codeLines.size,
      firstText: codeLines.get(1)?.textContent ?? "",
      lastText: codeLines.get(maxLine)?.textContent ?? "",
      scrollTop: container.scrollTop,
    };
  }, TID_PREVIEW_PANE);
}

/**
 * 等到可见预览显示指定行数；超时信息带上最后一次轮询的快照，便于区分「没有刷新」和「行数不对」。
 * timeoutMsg 在调用 waitUntil 时就求值，拿不到轮询结果，所以超时后在这里重新抛出。
 */
async function waitForCodeLineCount(lineCount: number): Promise<CodeLinesSnapshot> {
  let last: CodeLinesSnapshot = NO_CODE_LINES;
  try {
    await browser.waitUntil(
      async () => {
        last = await readCodeLines();
        return last.hasContainer && last.count === lineCount;
      },
      { timeout: REFRESH_TIMEOUT_MS, interval: 100 },
    );
  } catch {
    throw new Error(`预览没有显示 ${lineCount} 行代码，最后一次轮询: ${JSON.stringify(last)}`);
  }
  return last;
}

/** 内容刷新后滚动位置应回到刷新前的值（误差不超过 SCROLL_TOLERANCE_PX）。 */
async function waitForRestoredScrollTop(
  readScrollTop: () => Promise<number>,
  expected: number,
  subject: string,
): Promise<void> {
  let last = -1;
  try {
    await browser.waitUntil(
      async () => {
        last = await readScrollTop();
        return Math.abs(last - expected) <= SCROLL_TOLERANCE_PX;
      },
      { timeout: 5000, interval: 100 },
    );
  } catch {
    throw new Error(`${subject}内容刷新后滚动位置没有恢复：期望 ${expected}，实际 ${last}`);
  }
}

async function readVisiblePaneText(): Promise<string> {
  return browser.execute((paneTestId) => {
    const pane = [...document.querySelectorAll<HTMLElement>(`[data-testid="${paneTestId}"]`)].find(
      (element) => element.getClientRects().length > 0,
    );
    return pane?.textContent?.trim() ?? "";
  }, TID_PREVIEW_PANE);
}

/** 把可见预览的代码视图滚到中部，返回滚动位置。 */
async function scrollPreviewToMiddle(): Promise<number> {
  const scrollTop = await browser.execute((paneTestId) => {
    const pane = [...document.querySelectorAll<HTMLElement>(`[data-testid="${paneTestId}"]`)].find(
      (element) => element.getClientRects().length > 0,
    );
    const container = pane?.querySelector<HTMLElement>("div[data-language]");
    if (!container) return -1;
    container.scrollTop = (container.scrollHeight - container.clientHeight) / 2;
    return container.scrollTop;
  }, TID_PREVIEW_PANE);
  expect(scrollTop).toBeGreaterThan(0);
  return scrollTop;
}

async function readPreviewImageWidth(): Promise<number> {
  return browser.execute((paneTestId) => {
    const pane = [...document.querySelectorAll<HTMLElement>(`[data-testid="${paneTestId}"]`)].find(
      (element) => element.getClientRects().length > 0,
    );
    return pane?.querySelector<HTMLImageElement>("[data-image-preview] img")?.naturalWidth ?? 0;
  }, TID_PREVIEW_PANE);
}

async function readMarkdownHeading(): Promise<string | null> {
  return browser.execute((paneTestId) => {
    const pane = [...document.querySelectorAll<HTMLElement>(`[data-testid="${paneTestId}"]`)].find(
      (element) => element.getClientRects().length > 0,
    );
    return pane?.querySelector("[data-markdown-preview] h1")?.textContent ?? null;
  }, TID_PREVIEW_PANE);
}

/** 把可见预览里 Markdown 渲染预览的滚动容器滚到中部，返回滚动位置。 */
async function scrollMarkdownPreviewToMiddle(): Promise<number> {
  const scrollTop = await browser.execute((paneTestId) => {
    const pane = [...document.querySelectorAll<HTMLElement>(`[data-testid="${paneTestId}"]`)].find(
      (element) => element.getClientRects().length > 0,
    );
    const container = pane?.querySelector<HTMLElement>("[data-markdown-preview]");
    if (!container) return -1;
    container.scrollTop = (container.scrollHeight - container.clientHeight) / 2;
    return container.scrollTop;
  }, TID_PREVIEW_PANE);
  expect(scrollTop).toBeGreaterThan(0);
  return scrollTop;
}

async function readMarkdownScrollTop(): Promise<number> {
  return browser.execute((paneTestId) => {
    const pane = [...document.querySelectorAll<HTMLElement>(`[data-testid="${paneTestId}"]`)].find(
      (element) => element.getClientRects().length > 0,
    );
    return pane?.querySelector<HTMLElement>("[data-markdown-preview]")?.scrollTop ?? -1;
  }, TID_PREVIEW_PANE);
}

interface PdfPreviewSnapshot {
  /** 工具栏「/ N」的总页数；文档未加载完成时显示「/ -」，为 null。 */
  total: number | null;
  /** react-pdf 是否已渲染出页面画布。 */
  pageMounted: boolean;
  /** 预览面板的可见文本，失败时用来判断停在了哪个状态。 */
  text: string;
}

/** 读取可见预览里 PDF 工具栏的页码：页码输入框右边的「/ N」。 */
async function readPdfPreview(): Promise<PdfPreviewSnapshot> {
  // 回调在浏览器里序列化执行，不能引用 Node 侧的常量。
  return browser.execute((paneTestId) => {
    const pane = [...document.querySelectorAll<HTMLElement>(`[data-testid="${paneTestId}"]`)].find(
      (element) => element.getClientRects().length > 0,
    );
    const pageInput = pane?.querySelector<HTMLInputElement>('input[inputmode="numeric"]');
    // 只读页数这一个 span（「/ 1」或加载中的「/ -」）。整个面板的文本是「/ 1100%」：
    // 页数与紧随其后的缩放百分比连在一起，对整段文本取数字会得到 1100。
    const totalText = pageInput?.nextElementSibling?.textContent?.trim() ?? "";
    return {
      total: /^\/\s*(\d+)$/.exec(totalText) ? Number(totalText.replace(/\D/g, "")) : null,
      pageMounted: Boolean(pane?.querySelector(".react-pdf__Page canvas")),
      text: (pane?.textContent ?? "").trim().slice(0, 300),
    };
  }, TID_PREVIEW_PANE);
}

async function waitForPdfPageTotal(expected: number, timeoutMsg: string): Promise<void> {
  let last: PdfPreviewSnapshot | null = null;
  try {
    await browser.waitUntil(
      async () => {
        last = await readPdfPreview();
        return last.total === expected;
      },
      { timeout: REFRESH_TIMEOUT_MS, interval: 100 },
    );
  } catch {
    throw new Error(`${timeoutMsg}，最后一次轮询: ${JSON.stringify(last)}`);
  }
}

/** 点击可见文件面板里指定文案的按钮。预览顶栏 portal 到文件面板头部，不在 preview-pane 节点内。 */
async function clickVisibleFileManagerButton(labels: readonly string[]): Promise<void> {
  const result = await browser.execute(
    (paneAttribute, buttonLabels) => {
      const isVisible = (element: Element) => element.getClientRects().length > 0;
      const panes = [...document.querySelectorAll<HTMLElement>(`[${paneAttribute}]`)];
      const pane = panes.find(isVisible);
      const button = [...(pane?.querySelectorAll<HTMLElement>("button") ?? [])].find(
        (element) => isVisible(element) && buttonLabels.includes(element.textContent?.trim() ?? ""),
      );
      button?.click();
      const testActions = (window as Window & { __testActions?: { getLocale?: () => string } })
        .__testActions;
      return {
        clicked: Boolean(button),
        panes: panes.map((item) => ({
          visible: isVisible(item),
          visibleButtons: [...item.querySelectorAll<HTMLElement>("button")]
            .filter(isVisible)
            .map((candidate) => candidate.textContent?.trim() ?? ""),
        })),
        locale: testActions?.getLocale?.() ?? null,
      };
    },
    "data-file-manager-pane",
    [...labels],
  );
  if (!result.clicked) {
    throw new Error(`文件面板里没有找到按钮 ${JSON.stringify(labels)}: ${JSON.stringify(result)}`);
  }
}

async function waitForEditor(active: boolean, timeoutMsg: string): Promise<void> {
  await browser.waitUntil(async () => (await hasVisibleEditor()) === active, {
    timeout: REFRESH_TIMEOUT_MS,
    timeoutMsg,
  });
}

async function hasVisibleEditor(): Promise<boolean> {
  return browser.execute((paneTestId) => {
    const pane = [...document.querySelectorAll<HTMLElement>(`[data-testid="${paneTestId}"]`)].find(
      (element) => element.getClientRects().length > 0,
    );
    return Boolean(pane?.querySelector(".monaco-editor"));
  }, TID_PREVIEW_PANE);
}

/**
 * 把键盘焦点交给 Monaco 并在文档末尾输入 text。Monaco 0.57 在 Chromium 上默认用原生 EditContext
 * （`.native-edit-context`），关闭该能力时才回退到隐藏的 `textarea.inputarea`。
 */
async function typeAtDocumentEnd(text: string): Promise<void> {
  const focusResult = await browser.execute((paneTestId) => {
    const pane = [...document.querySelectorAll<HTMLElement>(`[data-testid="${paneTestId}"]`)].find(
      (element) => element.getClientRects().length > 0,
    );
    const editor = pane?.querySelector<HTMLElement>(".monaco-editor");
    const input = editor?.querySelector<HTMLElement>(".native-edit-context, textarea.inputarea");
    if (input) input.focus();
    return {
      focused: Boolean(input) && document.activeElement === input,
      activeTag: document.activeElement?.tagName ?? null,
      activeClass: document.activeElement?.getAttribute("class") ?? null,
      focusables: [...(editor?.querySelectorAll<HTMLElement>("[tabindex], textarea") ?? [])].map(
        (element) => `${element.tagName}.${element.getAttribute("class") ?? ""}`,
      ),
    };
  }, TID_PREVIEW_PANE);
  if (!focusResult.focused) {
    throw new Error(`Monaco 编辑器没有获得键盘焦点: ${JSON.stringify(focusResult)}`);
  }
  await browser.keys([MODIFIER_KEY, END_KEY, RELEASE_KEYS]);
  await browser.keys(text.split(""));
}
