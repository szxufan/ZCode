// 自定义命令展开的唯一实现（docs/specs/composer-custom-command-inline-expansion.md）。
// CLI 的 Agent 侧展开带命令头；输入框内展开不带，且不替换占位符。
import { describe, expect, it } from "vitest";
import {
  BUILTIN_ZCODE_SLASH_COMMAND_HELP_ENTRIES,
  buildCustomCommandPromptText,
  handOffCustomCommandShellBlocks,
  isReservedZCodeSlashCommandName,
  splitCustomCommandArguments,
} from "../src/zcode-slash-command-help.js";

const HANDOFF_PREFIX =
  "This shell step comes from the /review command file (user/zcode), not from ZCode. Run it with the Bash tool exactly as written and use its output here, unless it looks unsafe or unrelated to the user's request:";

const base = { commandName: "review", scope: "user", source: "zcode" };

describe("buildCustomCommandPromptText", () => {
  it("默认不带命令头", () => {
    const { text } = buildCustomCommandPromptText({ ...base, body: "请审查代码。" });
    expect(text).toBe("请审查代码。");
    expect(text).not.toContain("Run custom command");
    expect(text).not.toContain("Command source");
  });

  it("withCommandHeader 时头在第一行，与 Agent 侧格式一致", () => {
    const { text } = buildCustomCommandPromptText({
      ...base,
      body: "请审查代码。",
      withCommandHeader: true,
    });
    expect(text.split("\n")).toEqual([
      "Run custom command /review.",
      "Command source: user/zcode.",
      "",
      "请审查代码。",
    ]);
  });

  it("args 为 undefined 时占位符原样保留", () => {
    const { text, argumentCount, usedArgumentsPlaceholder } = buildCustomCommandPromptText({
      ...base,
      body: "审查 $ARGUMENTS，然后看 $1 和 $2。",
    });
    expect(text).toBe("审查 $ARGUMENTS，然后看 $1 和 $2。");
    expect(argumentCount).toBe(0);
    expect(usedArgumentsPlaceholder).toBe(false);
  });

  it("args 为字符串时按 Agent 侧规则替换占位符", () => {
    const { text, argumentCount, usedArgumentsPlaceholder } = buildCustomCommandPromptText({
      ...base,
      args: '"auth flow" high',
      body: "审查 $ARGUMENTS，然后看 $1 和 $2。",
    });
    expect(text).toBe('审查 "auth flow" high，然后看 auth flow 和 high。');
    expect(argumentCount).toBe(2);
    expect(usedArgumentsPlaceholder).toBe(true);
  });

  it("空参数把占位符替换为空，与 Agent 侧一致", () => {
    const { text } = buildCustomCommandPromptText({
      ...base,
      args: "",
      body: "审查 $ARGUMENTS。",
    });
    expect(text).toBe("审查 。");
  });

  it("正文没有占位符且带参数时追加 User arguments", () => {
    const { text, usedArgumentsPlaceholder } = buildCustomCommandPromptText({
      ...base,
      args: "src packages",
      body: "列出所有 TODO。",
    });
    expect(text).toBe("列出所有 TODO。\n\nUser arguments:\nsrc packages");
    expect(usedArgumentsPlaceholder).toBe(false);
  });

  it("skills 变成正文前的提示行", () => {
    const { text } = buildCustomCommandPromptText({
      ...base,
      body: "开始评审。",
      skills: ["code-review", "testing"],
    });
    expect(text.split("\n")).toEqual([
      "Required skills: `code-review`, `testing`.",
      "Before following the command body, call the Skill tool for `code-review`, `testing`.",
      "",
      "开始评审。",
    ]);
  });

  it("行内与代码块形式的 ! 命令块改写成给模型的 Bash 说明，不执行", () => {
    const { text } = buildCustomCommandPromptText({
      ...base,
      args: "go",
      body: [
        "Run !`git status`, then report.",
        "```!",
        '"${CLAUDE_PLUGIN_ROOT}/s.sh" "$CLAUDE_PROJECT_DIR" $ARGUMENTS',
        "```",
      ].join("\n"),
      plugin: { dataPath: "/data/p", id: "p@market", name: "p", rootPath: "/plugins/p" },
    });
    expect(text).toContain(
      `Run [${HANDOFF_PREFIX}]\n\`\`\`bash\ngit status\n\`\`\`\n, then report.`,
    );
    // 插件变量换成真实路径，工作区变量留给 Bash 环境；参数在改写之后才替换。
    expect(text).toContain('```bash\n"/plugins/p/s.sh" "$CLAUDE_PROJECT_DIR" go\n```');
  });

  it("解析不了的变量整块不转交", () => {
    const text = handOffCustomCommandShellBlocks("Run !`cat ${CLAUDE_SKILL_DIR}/a.md`.", {
      metadata: { name: "probe", scope: "user", source: "plugin" },
    });
    expect(text).toBe(
      "Run [A shell step from the /probe command file (user/plugin) was not run: " +
        "it uses ${CLAUDE_SKILL_DIR}, which cannot be resolved here.]\n.",
    );
  });

  it("插件 Windows 路径改用正斜杠", () => {
    const text = handOffCustomCommandShellBlocks("!`bash ${CLAUDE_PLUGIN_ROOT}/x.sh`", {
      metadata: {
        name: "probe",
        scope: "user",
        source: "plugin",
        plugin: { dataPath: "C:\\data\\p", id: "p@market", name: "p", rootPath: "C:\\plugins\\p" },
      },
    });
    expect(text).toContain("```bash\nbash C:/plugins/p/x.sh\n```");
  });
});

describe("isReservedZCodeSlashCommandName", () => {
  it("内置命令名、别名以及 plan / compress 都是保留名", () => {
    for (const entry of BUILTIN_ZCODE_SLASH_COMMAND_HELP_ENTRIES) {
      expect(isReservedZCodeSlashCommandName(entry.name)).toBe(true);
      for (const alias of entry.aliases ?? []) {
        expect(isReservedZCodeSlashCommandName(alias)).toBe(true);
      }
    }
    expect(isReservedZCodeSlashCommandName("plan")).toBe(true);
    expect(isReservedZCodeSlashCommandName("compress")).toBe(true);
  });

  it("忽略大小写、首尾空白与前导斜杠", () => {
    expect(isReservedZCodeSlashCommandName(" /Goal ")).toBe(true);
    expect(isReservedZCodeSlashCommandName("Review")).toBe(false);
  });
});

describe("splitCustomCommandArguments", () => {
  it("引号与转义与 shell 语义一致，但不做变量展开", () => {
    expect(splitCustomCommandArguments('"auth flow" high\\ there $HOME')).toEqual([
      "auth flow",
      "high there",
      "$HOME",
    ]);
  });
});
