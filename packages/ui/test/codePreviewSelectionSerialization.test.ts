import { describe, expect, it } from "vitest";
import { conversationQuoteSchema } from "@zcode/shared";
import {
  buildPromptWithConversationSelections,
  isConversationSelectionReference,
  parsePromptConversationSelections,
  retainSelectionCommentsWithLiveSource,
  type CodeSelectionReference,
  type ConversationSelectionReference,
} from "@/lib/conversationSelectionReference.js";

const CODE_REFERENCE: CodeSelectionReference = {
  id: "ref-1",
  contentType: "code",
  sourceKey: "/tmp/notes.txt",
  sourceTitle: "/tmp/notes.txt",
  path: "/tmp/notes.txt",
  text: "SELECTED",
  lineStart: 2,
  lineEnd: 4,
};

describe("code 引用序列化与解析往返", () => {
  it("userselect 块成对携带 lineStart/lineEnd，缺省时不输出字段", () => {
    const withLines = buildPromptWithConversationSelections("正文", [CODE_REFERENCE]);
    expect(withLines).toContain("# userselect:");
    expect(JSON.parse(withLines.match(/```userselect\n([\s\S]*?)\n```/)![1]!)).toEqual([
      { path: "/tmp/notes.txt", text: "SELECTED", lineStart: 2, lineEnd: 4 },
    ]);

    const withoutLines = buildPromptWithConversationSelections("正文", [
      { ...CODE_REFERENCE, lineStart: undefined, lineEnd: undefined },
    ]);
    expect(JSON.parse(withoutLines.match(/```userselect\n([\s\S]*?)\n```/)![1]!)).toEqual([
      { path: "/tmp/notes.txt", text: "SELECTED" },
    ]);
  });

  it("parsePromptConversationSelections 恢复行号区间；只有单个行号字段视为非法整块", () => {
    const block = buildPromptWithConversationSelections("正文", [CODE_REFERENCE]);
    const parsed = parsePromptConversationSelections(block);
    expect(parsed.visibleContent).toBe("正文");
    expect(parsed.references).toEqual([
      { path: "/tmp/notes.txt", text: "SELECTED", lineStart: 2, lineEnd: 4 },
    ]);

    const broken = `正文\n\n# userselect:\n\`\`\`userselect\n${JSON.stringify([
      { path: "/tmp/notes.txt", text: "SELECTED", lineStart: 2 },
    ])}\n\`\`\``;
    const rejected = parsePromptConversationSelections(broken);
    expect(rejected.references).toEqual([]);
    expect(rejected.visibleContent).toBe(broken);
  });

  it("isConversationSelectionReference 识别 code 引用", () => {
    expect(isConversationSelectionReference(CODE_REFERENCE)).toBe(true);
    expect(isConversationSelectionReference({ contentType: "code" })).toBe(false);
  });

  it("解析拒绝非正整数或非整数的行号，schema 要求行号成对出现", () => {
    for (const bad of [
      { path: "/tmp/notes.txt", text: "SELECTED", lineStart: 0, lineEnd: 2 },
      { path: "/tmp/notes.txt", text: "SELECTED", lineStart: 1.5, lineEnd: 2 },
      { path: "/tmp/notes.txt", text: "SELECTED", lineStart: -1, lineEnd: 2 },
      { path: "/tmp/notes.txt", text: "SELECTED", lineStart: 2, lineEnd: 0 },
    ]) {
      const block = `正文\n\n# userselect:\n\`\`\`userselect\n${JSON.stringify([bad])}\n\`\`\``;
      expect(parsePromptConversationSelections(block).references).toEqual([]);
    }
    expect(conversationQuoteSchema.safeParse({ text: "SELECTED", lineStart: 2 }).success).toBe(
      false,
    );
    expect(
      conversationQuoteSchema.safeParse({ text: "SELECTED", lineStart: 2, lineEnd: 4 }).success,
    ).toBe(true);
    expect(conversationQuoteSchema.safeParse({ text: "SELECTED" }).success).toBe(true);
  });

  it("isConversationSelectionReference 拒绝非法或单侧行号的 code 引用", () => {
    expect(isConversationSelectionReference({ ...CODE_REFERENCE, lineStart: 0 })).toBe(false);
    expect(isConversationSelectionReference({ ...CODE_REFERENCE, lineStart: 1.5 })).toBe(false);
    expect(isConversationSelectionReference({ ...CODE_REFERENCE, lineEnd: undefined })).toBe(false);
    expect(isConversationSelectionReference({ ...CODE_REFERENCE, lineStart: undefined })).toBe(
      false,
    );
  });

  it("rewind 删除来源行时保留 code 引用（不挂在消息行上）", () => {
    const messageReference = {
      id: "ref-2",
      sourceSessionId: "session-1",
      sourceRowId: 7,
      contentType: "assistant",
      text: "annotated",
      comment: "why?",
    } as ConversationSelectionReference;
    const retained = retainSelectionCommentsWithLiveSource(
      [CODE_REFERENCE, messageReference],
      "session-1",
      { window: [], firstRowId: null },
    );
    expect(retained).toEqual([CODE_REFERENCE]);
  });
});
