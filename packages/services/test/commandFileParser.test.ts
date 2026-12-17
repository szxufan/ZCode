// 命令文件的 frontmatter 解析：skills 与 disable-noninteractive 供输入框内展开使用
// （docs/specs/composer-custom-command-inline-expansion.md）；description / argument-hint 行为不变。
import { describe, expect, it } from "vitest";
import { CommandFileParser } from "../src/commands/commandFileParser.js";

const FILE = "/home/dev/.zcode/commands/review.md";

describe("CommandFileParser.parseCommandFile", () => {
  it("没有 frontmatter 时正文原样返回", () => {
    expect(CommandFileParser.parseCommandFile("审查 $ARGUMENTS。", FILE)).toMatchObject({
      name: "/review",
      prompt: "审查 $ARGUMENTS。",
      skills: [],
      disableNonInteractive: false,
      description: undefined,
      argumentHint: undefined,
    });
  });

  it("读取 description、argument-hint 与逗号形式的 skills", () => {
    const parsed = CommandFileParser.parseCommandFile(
      [
        "---",
        "description: 审查代码",
        "argument-hint: [文件路径]",
        "skills: code-review, testing",
        "---",
        "",
        "开始评审。",
        "",
      ].join("\n"),
      FILE,
    );
    expect(parsed).toMatchObject({
      description: "审查代码",
      argumentHint: "[文件路径]",
      skills: ["code-review", "testing"],
      disableNonInteractive: false,
      prompt: "开始评审。",
    });
  });

  it("skills 兼容方括号与每行一个短横线的写法", () => {
    const bracketed = CommandFileParser.parseCommandFile(
      ["---", "skills: [a, b]", "---", "正文"].join("\n"),
      FILE,
    );
    expect(bracketed?.skills).toEqual(["a", "b"]);

    const dashed = CommandFileParser.parseCommandFile(
      ["---", "skills:", "  - a", "  - b", "---", "正文"].join("\n"),
      FILE,
    );
    expect(dashed?.skills).toEqual(["a", "b"]);
  });

  it("disable-noninteractive 只在 true / yes 时为真", () => {
    const enabled = CommandFileParser.parseCommandFile(
      ["---", "disable-noninteractive: true", "---", "正文"].join("\n"),
      FILE,
    );
    const yes = CommandFileParser.parseCommandFile(
      ["---", "disable-noninteractive: yes", "---", "正文"].join("\n"),
      FILE,
    );
    const disabled = CommandFileParser.parseCommandFile(
      ["---", "disable-noninteractive: false", "---", "正文"].join("\n"),
      FILE,
    );
    expect(enabled?.disableNonInteractive).toBe(true);
    expect(yes?.disableNonInteractive).toBe(true);
    expect(disabled?.disableNonInteractive).toBe(false);
  });
});
