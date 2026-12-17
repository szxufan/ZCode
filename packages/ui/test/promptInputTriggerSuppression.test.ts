// 输入框内展开自定义命令后的触发词抑制（docs/specs/composer-custom-command-inline-expansion.md）：
// 展开文本常以 `$ARGUMENTS`、`@xxx`、`/xxx` 结尾，写入后光标紧跟其后，不能被当成新的触发查询。
import { describe, expect, it } from "vitest";
import type { LexicalEditor } from "lexical";
import {
  isPromptInputTriggerSuppressed,
  suppressPromptInputTriggersUntilEdit,
} from "@/mentions/activePromptInputToken.js";

describe("promptInputTriggerSuppression", () => {
  it("没有登记时不抑制，光标前的触发符照常识别", () => {
    expect(isPromptInputTriggerSuppressed({} as LexicalEditor, "$ARGUMENTS")).toBe(false);
  });

  it("登记后，光标节点文本未变就一直抑制：slash 与 mention 两个 listener 共用这一份登记", () => {
    const editor = {} as LexicalEditor;
    suppressPromptInputTriggersUntilEdit(editor, "请审查 $ARGUMENTS");

    expect(isPromptInputTriggerSuppressed(editor, "请审查 $ARGUMENTS")).toBe(true);
    expect(isPromptInputTriggerSuppressed(editor, "请审查 $ARGUMENTS")).toBe(true);
  });

  it("用户修改了这段文本后失效，之后同一节点上的触发词照常识别", () => {
    const editor = {} as LexicalEditor;
    suppressPromptInputTriggersUntilEdit(editor, "请审查 $ARGUMENTS");

    expect(isPromptInputTriggerSuppressed(editor, "请审查 $ARGUMENTS，重点关注登录")).toBe(false);
    expect(isPromptInputTriggerSuppressed(editor, "请审查 $ARGUMENTS")).toBe(false);
  });

  it("按编辑器隔离", () => {
    const first = {} as LexicalEditor;
    const second = {} as LexicalEditor;
    suppressPromptInputTriggersUntilEdit(first, "/preview");

    expect(isPromptInputTriggerSuppressed(first, "/preview")).toBe(true);
    expect(isPromptInputTriggerSuppressed(second, "/preview")).toBe(false);
  });
});
