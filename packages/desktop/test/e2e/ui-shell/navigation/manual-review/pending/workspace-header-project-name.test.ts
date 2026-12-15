// 顶栏目录入口的项目名（docs/ui/workspace-header-structure.md「顶部目录入口的项目名」）
// manual-review E2E。草稿态由输入框上方的项目选择器显示项目名；首发后任务态只能依靠顶部目录入口。
// 只覆盖本地桌面主路径；Radix 菜单需要 pointerdown 手势才能打开，统一经 project-sidebar helper。
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TID_SIDE_PANE_FULL_VIEW_CONVERSATION_TAB,
  TID_SIDE_PANE_FULL_VIEW_HOST,
  TID_SIDE_PANE_FULL_VIEW_TOGGLE,
  TID_SIDE_PANE_TOGGLE,
  TID_WORKSPACE_HEADER,
  TID_WORKSPACE_PATH,
} from "@zcode/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  restoreElectronRendererContentSize,
  setCurrentElectronRendererContentSize,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { E2E_REPLY_TOKEN } from "#e2e/helpers/conversation-session";
import {
  openProjectMenuAction,
  projectNameForWorkspace,
  startDraftFromProject,
} from "#e2e/helpers/project-sidebar";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

const TEST_TIMEOUT_MS = 180_000;
const MEDIUM_WINDOW_WIDTH = 1000;
const START_WINDOW_WIDTH = 660;
const MIN_WINDOW_WIDTH = 480;
const WINDOW_STEP = 60;
const WINDOW_HEIGHT = 640;
// 标题区容器宽度小于 18rem 时项目名隐藏（docs/ui/workspace-header-structure.md）。
const TITLE_AREA_HIDE_PX = 288;
// 完整视图 tab 栏容器宽度小于 55rem 时项目名标签隐藏（docs/ui/side-pane-full-view.md）。
const TAB_BAR_LABEL_HIDE_PX = 880;
const WIDE_WINDOW_WIDTH = 1400;
const RENAMED_PROJECT = "Header Project E2E";
const SIDE_FRAME = '[data-workspace-side-frame="true"]';
const FULL_VIEW_HOST = `[data-testid="${TID_SIDE_PANE_FULL_VIEW_HOST}"]`;
const PANEL_TAB = "[data-side-pane-tab-id]";
const headerTrigger = () => $(`[data-testid="${TID_WORKSPACE_PATH}"]`);
const projectNameLabel = () => headerTrigger().$("[data-workspace-project-name]");
const headerContext = () => $('[data-testid="workspace-git-context"]');
const projectRow = () => $("[data-workspace-project-row]");
const fullViewProjectLabel = () => $("[data-workspace-project-label]");

async function saveScreenshot(name: string): Promise<void> {
  await browser.saveScreenshot(join(process.env.ZCODE_E2E_ARTIFACT_DIR!, `${name}.png`));
}

/** 项目名的容器查询基准：标题分区外层容器的实际宽度。 */
async function readTitleAreaWidth(): Promise<number> {
  return await browser.execute(
    () =>
      document.querySelector("[data-workspace-header-title-area]")?.getBoundingClientRect().width ??
      0,
  );
}

async function waitForHeaderProjectName(expected: string): Promise<void> {
  await browser.waitUntil(
    async () =>
      (await projectNameLabel().isExisting()) &&
      (await projectNameLabel().getText()).trim() === expected,
    { timeout: 30_000, interval: 200, timeoutMsg: `顶部目录入口没有显示项目名「${expected}」` },
  );
}

/** Escape 关闭后指针仍停在入口；先移出，再真实移入才能触发下一次 hover。 */
async function openHeaderContext(): Promise<void> {
  await browser.action("pointer").move({ x: 300, y: 400, origin: "viewport" }).perform();
  await headerTrigger().moveTo();
  await headerContext().waitForDisplayed({ timeoutMsg: "顶部目录浮层没有打开" });
}

async function closeHeaderContext(): Promise<void> {
  await browser.keys("Escape");
  await headerContext().waitForExist({ reverse: true, timeoutMsg: "顶部目录浮层没有关闭" });
  // 指针留在入口上时，窗口缩放会让入口移到指针下方而重新触发 hover；关闭后先移开。
  await browser.action("pointer").move({ x: 300, y: 400, origin: "viewport" }).perform();
}

/**
 * 侧栏收起时内容仍留在 DOM 中，只按宽度收拢；用对话 frame 左缘判断，
 * 不能等项目行消失。收起后左缘贴到窗口内沿，展开时让出侧栏宽度。
 */
async function waitForSidebarCollapsed(collapsed: boolean): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute((expectCollapsed) => {
        const left =
          document
            .querySelector('[data-workspace-conversation-frame="true"]')
            ?.getBoundingClientRect().left ?? -1;
        return left >= 0 && (expectCollapsed ? left < 40 : left >= 200);
      }, collapsed),
    {
      timeout: 15_000,
      interval: 100,
      timeoutMsg: collapsed ? "侧栏没有收起" : "侧栏没有重新展开",
    },
  );
}

async function ensureSidePaneExpanded(): Promise<void> {
  const isExpanded = () =>
    browser.execute((frameSelector) => {
      const panel = document.querySelector(frameSelector)?.parentElement;
      return Boolean(
        panel &&
        panel.getBoundingClientRect().width > 100 &&
        getComputedStyle(panel).opacity === "1",
      );
    }, SIDE_FRAME);
  if (await isExpanded()) return;
  const toggle = await $(
    `[data-testid="${TID_WORKSPACE_HEADER}"] [data-testid="${TID_SIDE_PANE_TOGGLE}"]`,
  );
  await toggle.waitForClickable({ timeout: 10_000 });
  await toggle.click();
  await browser.waitUntil(isExpanded, { timeout: 10_000, timeoutMsg: "Side Pane 未实际展开" });
}

// 完整视图只需要面板里有一个 tab；点不开终端时面板也会补建「新标签页」，两者都满足。
async function ensurePanelHasTab(): Promise<void> {
  if ((await $$(PANEL_TAB).length) > 0) return;
  const launcher = await $('[data-side-pane-open-tab-item="terminal"]');
  await launcher.waitForClickable({ timeout: 10_000 });
  await launcher.click();
  await browser.waitUntil(async () => (await $$(PANEL_TAB).length) > 0, {
    timeout: 10_000,
    timeoutMsg: "面板没有打开任何 tab",
  });
}

async function clickFullViewToggle(): Promise<void> {
  const toggle = await $(`${SIDE_FRAME} [data-testid="${TID_SIDE_PANE_FULL_VIEW_TOGGLE}"]`);
  await toggle.waitForClickable({ timeout: 10_000 });
  await toggle.click();
}

async function waitForHostMode(mode: "normal" | "floating"): Promise<void> {
  await browser.waitUntil(
    async () => (await $(FULL_VIEW_HOST).getAttribute("data-side-pane-full-view-host")) === mode,
    { timeout: 10_000, timeoutMsg: `完整视图宿主没有进入 ${mode}` },
  );
}

/** 完整视图 tab 栏容器（内容盒，不含侧栏收起后的左侧留白）的宽度。 */
async function readTabBarWidth(): Promise<number> {
  return await browser.execute((frameSelector) => {
    const list = document.querySelector(`${frameSelector} [role="tablist"]`);
    if (!list) return 0;
    const style = getComputedStyle(list);
    return (
      list.getBoundingClientRect().width -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight)
    );
  }, SIDE_FRAME);
}

describe("顶栏目录入口的项目名 manual-review E2E", () => {
  before(async () => {
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30_000);
    await prepareV4ConversationE2E();
  });

  after(async () => {
    await clearAppData();
  });

  it("HP-01: 首发后顶部目录入口显示项目名，侧栏收起后仍可见", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    const projectName = projectNameForWorkspace(DEFAULT_WORKSPACE);
    await startDraftFromProject(DEFAULT_WORKSPACE);
    // 草稿态还没有任务，顶栏不渲染目录入口；项目名此时由输入框上方的项目选择器承载。
    expect(await headerTrigger().isExisting()).toBe(false);

    const marker = `E2E_HEADER_PROJECT_NAME_${Date.now()}`;
    await sendV4Prompt(`${marker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`);
    await waitForV4AssistantMessageContaining(E2E_REPLY_TOKEN, 90_000);
    await waitForV4Pane(
      (snapshot) =>
        !snapshot.canStop && Boolean(snapshot.sessionId) && snapshot.sessionId !== "draft",
      "首条消息的 v4 会话没有完成",
      90_000,
    );

    await waitForHeaderProjectName(projectName);
    // 入口文字只有项目名，不带目录路径；可访问名称同样使用项目名。
    expect((await headerTrigger().getText()).trim()).toBe(projectName);
    expect((await headerTrigger().getAttribute("aria-label")) ?? "").toContain(projectName);
    await saveScreenshot("HP01-task");
    expect(await readTitleAreaWidth()).toBeGreaterThanOrEqual(TITLE_AREA_HIDE_PX);

    if (process.platform === "win32" || process.platform === "linux") {
      // macOS 的侧栏开关没有 testid；只在不依赖它的平台验证侧栏收起态。
      const toggle = $('[data-testid="desktop-top-logo-sidebar-toggle"]');
      await toggle.click();
      await waitForSidebarCollapsed(true);
      expect(await projectNameLabel().isDisplayed()).toBe(true);
      expect((await projectNameLabel().getText()).trim()).toBe(projectName);
      await saveScreenshot("HP01-sidebar-collapsed");
      await toggle.click();
      await waitForSidebarCollapsed(false);
    }
  });

  it("HP-02 / HP-03: 项目改名后入口与浮层跟随新名称；标题区过窄时回退纯图标", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    const directoryName = projectNameForWorkspace(DEFAULT_WORKSPACE);
    await openProjectMenuAction(DEFAULT_WORKSPACE, "edit");
    await $('[data-testid="virtual-project-name"]').setValue(RENAMED_PROJECT);
    await $('[data-testid="virtual-project-save"]').click();
    await $('[data-testid="virtual-project-name"]').waitForExist({ reverse: true });
    // 入口显示的是项目行名称，不是 workspace 路径的目录名。
    await waitForHeaderProjectName(RENAMED_PROJECT);

    // 项目名与首个目录名不同：浮层显示项目名行，目录组仍按目录名列出。
    await openHeaderContext();
    await projectRow().waitForDisplayed({ timeoutMsg: "浮层没有显示项目名行" });
    expect((await projectRow().getText()).trim()).toBe(RENAMED_PROJECT);
    const directory = headerContext().$('[data-testid="workspace-git-directory"]');
    await directory.waitForDisplayed();
    expect(await directory.getText()).toContain(directoryName);
    await saveScreenshot("HP02-context");
    await closeHeaderContext();

    // 中间宽度下项目名可见并按标题区宽度截断；随后逐级收窄到标题区容器不足 18rem。
    // 窗口有最小宽度，不能假设单一尺寸在所有平台都达标。
    const original = await setCurrentElectronRendererContentSize(
      MEDIUM_WINDOW_WIDTH,
      WINDOW_HEIGHT,
    );
    // 各状态下窗口宽度与标题区容器宽度留证，便于人工核对阈值。
    const widths: Record<string, { windowWidth: number; titleAreaWidth: number }> = {};
    const recordWidth = async (key: string, windowWidth: number) => {
      widths[key] = { windowWidth, titleAreaWidth: await readTitleAreaWidth() };
    };
    try {
      await browser.waitUntil(async () => await projectNameLabel().isDisplayed(), {
        timeoutMsg: "中间宽度下项目名没有显示",
      });
      expect(await readTitleAreaWidth()).toBeGreaterThanOrEqual(TITLE_AREA_HIDE_PX);
      await recordWidth("medium", MEDIUM_WINDOW_WIDTH);
      await saveScreenshot("HP03-medium");

      // 从窄往宽逐档放大，停在项目名仍可见的最窄一档：此时截断最明显，留证供人工复核。
      let shownWidth = START_WINDOW_WIDTH;
      await setCurrentElectronRendererContentSize(shownWidth, WINDOW_HEIGHT);
      while (!(await projectNameLabel().isDisplayed()) && shownWidth < MEDIUM_WINDOW_WIDTH) {
        shownWidth += WINDOW_STEP;
        await setCurrentElectronRendererContentSize(shownWidth, WINDOW_HEIGHT);
      }
      expect(shownWidth).toBeLessThan(MEDIUM_WINDOW_WIDTH);
      expect(await projectNameLabel().isDisplayed()).toBe(true);
      expect(await readTitleAreaWidth()).toBeGreaterThanOrEqual(TITLE_AREA_HIDE_PX);
      await recordWidth("tightestShown", shownWidth);
      await saveScreenshot("HP03-tightest-shown");

      let width = START_WINDOW_WIDTH;
      await setCurrentElectronRendererContentSize(width, WINDOW_HEIGHT);
      while ((await readTitleAreaWidth()) >= TITLE_AREA_HIDE_PX) {
        if (width <= MIN_WINDOW_WIDTH) {
          throw new Error(
            `窗口收窄到 ${width}px 后标题区仍有 ${await readTitleAreaWidth()}px，无法复现项目名隐藏`,
          );
        }
        width -= WINDOW_STEP;
        await setCurrentElectronRendererContentSize(width, WINDOW_HEIGHT);
      }
      await browser.waitUntil(async () => !(await projectNameLabel().isDisplayed()), {
        timeoutMsg: "标题区过窄时项目名没有隐藏",
      });
      expect(await headerTrigger().isDisplayed()).toBe(true);
      expect((await headerTrigger().getText()).trim()).toBe("");
      await recordWidth("hidden", width);
      await writeFile(
        join(process.env.ZCODE_E2E_ARTIFACT_DIR!, "HP03-widths.json"),
        JSON.stringify(widths, null, 2),
        "utf8",
      );
      await saveScreenshot("HP03-narrow");

      // 回退纯图标后，浮层仍是项目名的读取入口。
      await openHeaderContext();
      await projectRow().waitForDisplayed({ timeoutMsg: "窄屏下浮层没有显示项目名行" });
      expect((await projectRow().getText()).trim()).toBe(RENAMED_PROJECT);
      await saveScreenshot("HP03-narrow-context");
      await closeHeaderContext();
    } finally {
      await restoreElectronRendererContentSize(original);
    }
    await browser.waitUntil(async () => await projectNameLabel().isDisplayed(), {
      timeoutMsg: "恢复窗口宽度后项目名没有重新出现",
    });
  });

  it("HP-04: 完整视图由 tab 栏显示项目名标签，位于对话 tab 之前；退出后恢复顶栏入口", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    await ensureSidePaneExpanded();
    await ensurePanelHasTab();
    const original = await setCurrentElectronRendererContentSize(WIDE_WINDOW_WIDTH, WINDOW_HEIGHT);
    try {
      await clickFullViewToggle();
      await waitForHostMode("floating");
      // 完整视图不渲染顶栏，项目名改由 tab 栏承担。
      await $('[data-testid="workspace-header"]').waitForExist({
        reverse: true,
        timeoutMsg: "完整视图仍在渲染顶栏",
      });
      await fullViewProjectLabel().waitForDisplayed({
        timeoutMsg: "完整视图 tab 栏没有显示项目名标签",
      });
      expect((await fullViewProjectLabel().getText()).trim()).toBe(RENAMED_PROJECT);
      expect(
        await browser.execute(
          (labelSelector, tabId) => {
            const label = document.querySelector(labelSelector);
            const tab = document.querySelector(`[data-testid="${tabId}"]`);
            return Boolean(
              label && tab && label.compareDocumentPosition(tab) & Node.DOCUMENT_POSITION_FOLLOWING,
            );
          },
          "[data-workspace-project-label]",
          TID_SIDE_PANE_FULL_VIEW_CONVERSATION_TAB,
        ),
      ).toBe(true);
      // 标签不是按钮：显式留在 tab 栏的窗口拖拽区内。
      expect(
        await browser.execute(() =>
          getComputedStyle(document.querySelector("[data-workspace-project-label]")!)
            .getPropertyValue("-webkit-app-region")
            .trim(),
        ),
      ).toBe("drag");
      expect(await readTabBarWidth()).toBeGreaterThanOrEqual(TAB_BAR_LABEL_HIDE_PX);
      // 各状态下窗口宽度与 tab 栏容器宽度留证，便于人工核对阈值。
      const widths: Record<string, { windowWidth: number; tabBarWidth: number }> = {};
      widths.wide = { windowWidth: WIDE_WINDOW_WIDTH, tabBarWidth: await readTabBarWidth() };
      await saveScreenshot("HP04-full-view");

      // 从宽往窄逐档收窄，停在标签仍可见的最紧一档：此时面板 tab 剩余宽度最小，留证供人工复核。
      let shownWidth = WIDE_WINDOW_WIDTH;
      for (;;) {
        const next = shownWidth - WINDOW_STEP;
        if (next <= START_WINDOW_WIDTH) break;
        await setCurrentElectronRendererContentSize(next, WINDOW_HEIGHT);
        if (!(await fullViewProjectLabel().isDisplayed())) break;
        shownWidth = next;
      }
      await setCurrentElectronRendererContentSize(shownWidth, WINDOW_HEIGHT);
      await fullViewProjectLabel().waitForDisplayed({
        timeoutMsg: "回到最紧显示档后项目名标签没有重新出现",
      });
      widths.tightestShown = { windowWidth: shownWidth, tabBarWidth: await readTabBarWidth() };
      await saveScreenshot("HP04-full-view-tightest-shown");

      // tab 栏过窄时标签隐藏，不挤占面板 tab。
      await setCurrentElectronRendererContentSize(START_WINDOW_WIDTH, WINDOW_HEIGHT);
      await browser.waitUntil(async () => !(await fullViewProjectLabel().isDisplayed()), {
        timeoutMsg: "tab 栏收窄后项目名标签没有隐藏",
      });
      widths.hidden = { windowWidth: START_WINDOW_WIDTH, tabBarWidth: await readTabBarWidth() };
      await writeFile(
        join(process.env.ZCODE_E2E_ARTIFACT_DIR!, "HP04-widths.json"),
        JSON.stringify(widths, null, 2),
        "utf8",
      );
      await saveScreenshot("HP04-full-view-narrow");
      await setCurrentElectronRendererContentSize(WIDE_WINDOW_WIDTH, WINDOW_HEIGHT);
      await fullViewProjectLabel().waitForDisplayed({
        timeoutMsg: "恢复窗口宽度后项目名标签没有重新出现",
      });

      await clickFullViewToggle();
      await waitForHostMode("normal");
      await fullViewProjectLabel().waitForExist({
        reverse: true,
        timeoutMsg: "退出完整视图后项目名标签没有消失",
      });
      await waitForHeaderProjectName(RENAMED_PROJECT);
    } finally {
      await restoreElectronRendererContentSize(original);
    }
  });
});
