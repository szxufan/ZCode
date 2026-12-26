import { SelectionActionMenu } from "@/v4/SelectionActionMenu.js";
import {
  buildSelectionSideChatKey,
  getSelectionSideChatOpenState,
  requestSelectionSideChatOpen,
  subscribeSelectionSideChatRuntime,
} from "@/lib/selectionSideChatRuntime.js";
import { useCallback, useSyncExternalStore, type RefObject } from "react";
import { useTextSelection } from "@/hooks/useTextSelection.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { hasExcludedConversationSelectionEndpoint } from "@/lib/conversationSelectionGuard.js";
import { isNodeWithinRoot } from "@/lib/shadowDomTraversal.js";
import {
  CONVERSATION_SELECTION_MAX_TEXT_LENGTH,
  createConversationSelectionReference,
  dispatchConversationSelectionAdd,
  type MarkdownSelectionTarget,
} from "@/lib/conversationSelectionReference.js";

interface CodeSelectionPosition {
  text: string;
  top: number;
  bottom: number;
  center: number;
  lineStart: number | null;
  lineEnd: number | null;
}

/**
 * 从选区端点读取所在行号：@pierre/diffs 的行元素在 open shadow root 内带
 * data-line（从 1 起的显示行号，不含 firstLineNumber 偏移）。端点与所在行元素同处一个
 * shadow 树，closest 无需跨边界；任一端点解析不到行号时整体返回 null，引用退化为不带行号的文件选段。
 */
function describeSelectionLines(
  range: Range,
  firstLineNumber: number,
): { lineStart: number; lineEnd: number } | null {
  const lineOf = (node: Node) => {
    const element = node instanceof Element ? node : node.parentElement;
    const value = Number(element?.closest("[data-line]")?.getAttribute("data-line"));
    return Number.isFinite(value) && value > 0 ? value + firstLineNumber - 1 : null;
  };
  const start = lineOf(range.startContainer);
  const end = lineOf(range.endContainer);
  if (start == null || end == null) return null;
  return { lineStart: Math.min(start, end), lineEnd: Math.max(start, end) };
}

/**
 * 文本/代码视图（CodeContent）的划词浮层，动作与 Markdown 预览一致：
 * 「添加到当前任务」「在辅助对话中提问」。差异只在选区校验（跨 open Shadow DOM
 * 的包含判断）与引用内容（contentType "code"，携带可选行号区间）。
 */
export function CodeSelectionTooltip({
  rootRef,
  sourceKey,
  sourceTitle,
  sourcePath,
  firstLineNumber = 1,
  target,
  scopeKey,
}: {
  scopeKey: object;
  rootRef: RefObject<HTMLDivElement | null>;
  sourceKey: string;
  sourceTitle: string;
  sourcePath?: string;
  firstLineNumber?: number;
  target: MarkdownSelectionTarget;
}) {
  const { intl } = useZCodeIntl();
  const inspect = useCallback((): CodeSelectionPosition | null => {
    const root = rootRef.current;
    const selection = window.getSelection();
    if (!root || !selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const range = selection.getRangeAt(0);
    if (
      !isNodeWithinRoot(range.startContainer, root) ||
      !isNodeWithinRoot(range.endContainer, root)
    )
      return null;
    const element = (node: Node) => (node instanceof Element ? node : node.parentElement);
    if (
      hasExcludedConversationSelectionEndpoint(
        element(range.startContainer),
        element(range.endContainer),
      )
    )
      return null;
    const text = selection.toString().trim();
    if (!text) return null;
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) return null;
    const lines = describeSelectionLines(range, firstLineNumber);
    return {
      text,
      top: rect.top,
      bottom: rect.bottom,
      center: rect.left + rect.width / 2,
      lineStart: lines?.lineStart ?? null,
      lineEnd: lines?.lineEnd ?? null,
    };
  }, [rootRef, firstLineNumber]);
  const { state, close } = useTextSelection({
    rootRef,
    enabled: true,
    inspect,
    scopeKey,
    observeSelectionChange: true,
  });
  const sideKey = target.sessionId
    ? buildSelectionSideChatKey(target.workspaceKey, target.sessionId)
    : null;
  const sideState = useSyncExternalStore(
    subscribeSelectionSideChatRuntime,
    () => (sideKey ? getSelectionSideChatOpenState(sideKey) : "unavailable"),
    () => "unavailable",
  );
  if (!state) return null;
  const createReference = () =>
    createConversationSelectionReference({
      contentType: "code",
      sourceKey,
      sourceTitle,
      ...(sourcePath ? { path: sourcePath } : {}),
      ...(state.lineStart != null && state.lineEnd != null
        ? { lineStart: state.lineStart, lineEnd: state.lineEnd }
        : {}),
      text: state.text,
    });
  return (
    <SelectionActionMenu
      center={state.center}
      top={state.top}
      bottom={state.bottom}
      singleLimit={state.text.length > CONVERSATION_SELECTION_MAX_TEXT_LENGTH}
      sideActionDisabled={sideState !== "ready"}
      sideDisabledTitle={
        sideState === "ready"
          ? undefined
          : intl.formatMessage({
              id:
                sideState === "blocked"
                  ? "chat.selections.previewSideBlocked"
                  : "chat.selections.previewSideUnavailable",
            })
      }
      onAddToCurrentTask={() => {
        dispatchConversationSelectionAdd({
          targetSessionId: target.sessionId,
          draftScopeKey: target.draftScopeKey,
          workspaceKey: target.workspaceKey,
          reference: createReference(),
        });
        close();
      }}
      onAskInSideChat={() => {
        if (sideKey && requestSelectionSideChatOpen(sideKey, createReference())) close();
      }}
    />
  );
}
