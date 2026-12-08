export const MIN_PREVIEW_PANE_HEAVY_CONTENT_VISIBLE_INLINE_SIZE_PX = 96;

/** 「打开标签页」里内置的 Sites 入口打开的官方插件（只有一个 surface）。 */
export const SITES_PLUGIN_ID = "zcode-site@zcode-plugins-official";

export type OpenTabLauncherItemId =
  | "sites"
  | "selection-side-conversation"
  | "files"
  | "review"
  | "terminal"
  | "browser"
  | "developer-tools";

export function resolveOpenTabLauncherItemIds({
  developerToolsEnabled,
  isOfficeMode,
  canOpenSites,
  canOpenSelectionSideConversation,
}: {
  developerToolsEnabled: boolean;
  isOfficeMode: boolean;
  canOpenSites: boolean;
  canOpenSelectionSideConversation: boolean;
}): OpenTabLauncherItemId[] {
  // 办公模式只隐藏新建终端和审查入口；不能因固定六项而破坏既有模式约束。
  const ids: OpenTabLauncherItemId[] = ["files", "browser", "terminal", "review"];
  // 入口与实际打开能力共用条件，避免草稿、手机或远端出现无法执行的任务级操作。
  if (canOpenSites) ids.push("sites");
  if (canOpenSelectionSideConversation) ids.push("selection-side-conversation");
  if (developerToolsEnabled) ids.push("developer-tools");
  return ids.filter((id) => !isOfficeMode || (id !== "terminal" && id !== "review"));
}

export function shouldOfferSelectionSideConversation({
  activeTaskId,
  isMobileTextInputViewport,
}: {
  activeTaskId: string | null;
  isMobileTextInputViewport: boolean;
}): boolean {
  return Boolean(activeTaskId && !isMobileTextInputViewport);
}

export function resolveAnimatedSidePanePanelLayout() {
  return {
    collapsedSize: "0px",
    defaultSize: "0px",
    // 上限由对话列的最小宽度兜住，这里不再按比例卡（11-11 用户反馈拖不动）
    maxSize: "100%",
    minSize: "240px",
    useResizablePanel: true,
  };
}

export function shouldRenderPreviewPaneHeavyContent({
  isActiveTab,
  isMediaPreview = false,
  isResizeSettling = false,
  isSidePaneVisible,
  minVisibleInlineSizePx = MIN_PREVIEW_PANE_HEAVY_CONTENT_VISIBLE_INLINE_SIZE_PX,
  visibleInlineSizePx,
}: {
  isActiveTab: boolean;
  isMediaPreview?: boolean;
  isResizeSettling?: boolean;
  isSidePaneVisible: boolean;
  minVisibleInlineSizePx?: number;
  visibleInlineSizePx: number | null;
}) {
  if (!isSidePaneVisible || !isActiveTab) {
    return false;
  }

  if (isResizeSettling) {
    // 原生 video/audio 进入 HTML fullscreen 时会触发 resize；如果此时卸载
    // 媒体节点，浏览器会因 fullscreen 元素消失而立即退出全屏。
    return isMediaPreview;
  }

  if (visibleInlineSizePx === null) {
    return true;
  }

  return visibleInlineSizePx >= minVisibleInlineSizePx;
}
