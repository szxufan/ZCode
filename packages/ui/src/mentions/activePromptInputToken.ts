import type { LexicalEditor } from "lexical";
import {
  extractActivePromptInputTrigger,
  type ActivePromptInputTrigger,
} from "@/lib/promptInputTriggers.js";

export interface PromptInputTextSelectionSnapshot {
  cursorOffset: number;
  nodeKey: string;
  text: string;
  textBeforeCursor: string;
}

export interface ActivePromptInputTokenSnapshot extends ActivePromptInputTrigger {
  nodeKey: string;
  tokenEnd: number;
  tokenStart: number;
  tokenText: string;
}

function isCaretInsideToken(
  snapshot: ActivePromptInputTokenSnapshot,
  cursorOffset: number,
): boolean {
  return cursorOffset >= snapshot.tokenStart + 1 && cursorOffset <= snapshot.tokenEnd;
}

export function createActivePromptInputTokenSnapshot(
  selection: PromptInputTextSelectionSnapshot,
): ActivePromptInputTokenSnapshot | null {
  const activeTrigger = extractActivePromptInputTrigger(selection.textBeforeCursor);
  if (!activeTrigger) {
    return null;
  }

  const tokenStart = selection.cursorOffset - activeTrigger.query.length - 1;
  const tokenEnd = selection.cursorOffset;
  return {
    ...activeTrigger,
    nodeKey: selection.nodeKey,
    tokenEnd,
    tokenStart,
    tokenText: selection.text.slice(tokenStart, tokenEnd),
  };
}

export function reconcileActivePromptInputTokenSnapshot(
  previous: ActivePromptInputTokenSnapshot | null,
  selection: PromptInputTextSelectionSnapshot,
  selectionOnly: boolean,
): ActivePromptInputTokenSnapshot | null {
  if (!selectionOnly || !previous) {
    return createActivePromptInputTokenSnapshot(selection);
  }

  if (previous.nodeKey !== selection.nodeKey) {
    return null;
  }

  const currentTokenText = selection.text.slice(previous.tokenStart, previous.tokenEnd);
  if (currentTokenText !== previous.tokenText) {
    return createActivePromptInputTokenSnapshot(selection);
  }

  if (!isCaretInsideToken(previous, selection.cursorOffset)) {
    return null;
  }

  // ArrowLeft/ArrowRight 只改变 selection，token 文本并未改变。
  // 若仍按光标前缀重算 query，会反复过滤候选、重置 selectedIndex 并重建虚拟列表。
  return previous;
}

export function getActivePromptInputTokenReplacementRange(
  snapshot: ActivePromptInputTokenSnapshot | null,
  selection: PromptInputTextSelectionSnapshot,
): { end: number; start: number } | null {
  if (
    !snapshot ||
    snapshot.nodeKey !== selection.nodeKey ||
    !isCaretInsideToken(snapshot, selection.cursorOffset) ||
    selection.text.slice(snapshot.tokenStart, snapshot.tokenEnd) !== snapshot.tokenText
  ) {
    return null;
  }

  return { end: snapshot.tokenEnd, start: snapshot.tokenStart };
}

const suppressedCaretNodeTextByEditor = new WeakMap<LexicalEditor, string>();

/**
 * 程序化写入后、光标所在文本节点被修改之前，不把光标前的触发符识别为新的触发查询。
 *
 * 修复原因：输入框内展开自定义命令时，正文常以 `$ARGUMENTS`、`@xxx` 或 `/xxx` 结尾，写入后光标紧跟其后。
 * 之后 focus、点击等只改变选区的更新没有活动 token，listener 会直接按光标前文本新建 token，把 slash、
 * skill、引用面板重新打开。这里按编辑器记下写入后光标所在文本节点的内容，slash 与 mention 两个
 * listener 在激活触发词前检查；内容一旦变化（用户继续输入）即失效。
 */
export function suppressPromptInputTriggersUntilEdit(
  editor: LexicalEditor,
  caretNodeText: string,
): void {
  suppressedCaretNodeTextByEditor.set(editor, caretNodeText);
}

export function isPromptInputTriggerSuppressed(
  editor: LexicalEditor,
  caretNodeText: string,
): boolean {
  const suppressed = suppressedCaretNodeTextByEditor.get(editor);
  if (suppressed === undefined) {
    return false;
  }
  if (suppressed === caretNodeText) {
    return true;
  }
  suppressedCaretNodeTextByEditor.delete(editor);
  return false;
}
