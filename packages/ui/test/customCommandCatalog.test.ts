// 输入框内展开自定义命令（docs/specs/composer-custom-command-inline-expansion.md）：
// 客户端命令目录的构建、与 Agent 广播目录的合并、手打命令的发送前展开。
import { describe, expect, it } from "vitest";
import type { PluginCommand, UserCommand, ZCodeSlashCommand } from "@zcode/shared";
import {
  buildClientCustomCommandCatalog,
  buildInlineCustomCommandText,
  customCommandCatalogKey,
  expandTypedCustomCommand,
  mergeSlashCommandCatalog,
  parseTypedSlashCommandInvocation,
} from "@/lib/slashCommands.js";
import { mergeSlashCommandsAfterCommandRefresh } from "@/settings/pluginSlashCommandRefresh.js";

function userCommand(overrides: Partial<UserCommand> & { name: string }): UserCommand {
  return {
    id: `zcodeAgent:zcode:global:/${overrides.name}`,
    source: "user",
    agentSource: "zcodeAgent",
    prompt: `/${overrides.name} 的正文`,
    content: `/${overrides.name} 的正文`,
    filePath: `/home/dev/.zcode/commands/${overrides.name}.md`,
    location: { source: "zcode", scope: "user", directoryPath: "/home/dev/.zcode/commands" },
    enabled: true,
    scope: "global",
    ...overrides,
  };
}

const projectCommand = (name: string, prompt = `${name} 项目正文`) =>
  userCommand({
    name,
    prompt,
    content: prompt,
    scope: "project",
    location: {
      source: "agents",
      scope: "project",
      directoryPath: "/work/proj/.agents/commands",
      projectPath: "/work/proj",
    },
  });

const pluginCommand = (name: string): PluginCommand => ({
  id: `zcodeAgent:plugin:global:/${name}`,
  source: "plugin",
  enabled: true,
  scope: "global",
  pluginName: "demo-plugin",
  pluginMarketplace: "demo-marketplace",
  pluginEnabled: true,
  filePath: `/plugins/demo/commands/${name}.md`,
  prompt: `${name} 插件正文`,
  content: `${name} 插件正文`,
  name,
  description: "插件命令",
});

describe("buildClientCustomCommandCatalog", () => {
  it("本地 workspace：项目级与用户级合并", () => {
    const workspaceCommands = [projectCommand("deploy"), userCommand({ name: "review" })];
    const catalog = buildClientCustomCommandCatalog({
      localUserCommands: workspaceCommands.filter((command) => command.scope === "global"),
      workspaceCommands,
      workspaceIsRemote: false,
    });
    expect(catalog.map((command) => [command.name, command.scope])).toEqual([
      ["deploy", "project"],
      ["review", "user"],
    ]);
  });

  it("远程 workspace：项目级 > 本机用户级 > 远端用户级", () => {
    const catalog = buildClientCustomCommandCatalog({
      localUserCommands: [userCommand({ name: "Review", prompt: "本机 review" })],
      workspaceCommands: [
        userCommand({ name: "review", prompt: "远端 review" }),
        projectCommand("review", "项目 review"),
        userCommand({ name: "remote-only", prompt: "远端独有" }),
      ],
      workspaceIsRemote: true,
    });
    expect(catalog.map((command) => [command.name, command.body])).toEqual([
      ["remote-only", "远端独有"],
      ["review", "项目 review"],
    ]);
  });

  it("远程 workspace 的用户级命令在本机同名命令之后", () => {
    const catalog = buildClientCustomCommandCatalog({
      localUserCommands: [userCommand({ name: "review", prompt: "本机 review" })],
      workspaceCommands: [userCommand({ name: "review", prompt: "远端 review" })],
      workspaceIsRemote: true,
    });
    expect(catalog).toHaveLength(1);
    expect(catalog[0]?.body).toBe("本机 review");
  });

  it("禁用、保留名、App 本地命令同名、disable-noninteractive 的命令不进目录", () => {
    const workspaceCommands = [
      userCommand({ name: "off", enabled: false }),
      userCommand({ name: "Goal" }),
      userCommand({ name: "target" }),
      userCommand({ name: "plan" }),
      userCommand({ name: "side" }),
      userCommand({ name: "config", disableNonInteractive: true }),
      userCommand({ name: "ok" }),
    ];
    const catalog = buildClientCustomCommandCatalog({
      localUserCommands: workspaceCommands,
      workspaceCommands,
      workspaceIsRemote: false,
    });
    expect(catalog.map((command) => command.name)).toEqual(["ok"]);
  });

  it("保留展示名与展开所需的材料", () => {
    const [command] = buildClientCustomCommandCatalog({
      localUserCommands: [
        userCommand({
          name: "git/Commit",
          prompt: "提交 $ARGUMENTS",
          description: "提交代码",
          argumentHint: "[message]",
          skills: ["git-helper"],
        }),
      ],
      workspaceCommands: [],
      workspaceIsRemote: false,
    });
    expect(command).toMatchObject({
      name: "git/commit",
      displayName: "git/Commit",
      description: "提交代码",
      argumentHint: "[message]",
      body: "提交 $ARGUMENTS",
      skills: ["git-helper"],
      scope: "user",
      source: "zcode",
    });
  });
});

describe("mergeSlashCommandCatalog", () => {
  const agentCommands: ZCodeSlashCommand[] = [
    { name: "goal", description: "目标", source: "builtin" },
    { name: "review", description: "Agent 目录里的旧条目", source: "custom" },
    { name: "zcode-guide:help", description: "插件命令", source: "custom" },
  ];

  it("客户端目录为空时原样返回 Agent 目录", () => {
    expect(mergeSlashCommandCatalog(agentCommands, [])).toEqual(agentCommands);
  });

  it("同名时客户端条目原位覆盖，其余保持不变，新命令追加在末尾", () => {
    const catalog = buildClientCustomCommandCatalog({
      localUserCommands: [
        userCommand({ name: "Review", description: "客户端描述", argumentHint: "[path]" }),
        userCommand({ name: "deploy", description: "部署" }),
      ],
      workspaceCommands: [],
      workspaceIsRemote: false,
    });
    expect(mergeSlashCommandCatalog(agentCommands, catalog)).toEqual([
      { name: "goal", description: "目标", source: "builtin" },
      {
        name: "Review",
        description: "客户端描述",
        inputHint: "/Review [path]",
        source: "custom",
        scope: "user",
      },
      { name: "zcode-guide:help", description: "插件命令", source: "custom" },
      {
        name: "deploy",
        description: "部署",
        inputHint: "/deploy",
        source: "custom",
        scope: "user",
      },
    ]);
  });

  it("合并结果透传客户端目录的 scope，供 / 面板按项目级/用户级分组", () => {
    const catalog = buildClientCustomCommandCatalog({
      localUserCommands: [userCommand({ name: "deploy", description: "部署" })],
      workspaceCommands: [projectCommand("ship")],
      workspaceIsRemote: false,
    });
    const merged = mergeSlashCommandCatalog(agentCommands, catalog);
    expect(merged.map((command) => [command.name, command.scope])).toEqual(
      expect.arrayContaining([
        ["deploy", "user"],
        ["ship", "project"],
      ]),
    );
  });
});

describe("mergeSlashCommandsAfterCommandRefresh", () => {
  it("刷新重建的自定义命令带来源 scope，内置命令原样保留", () => {
    const current: ZCodeSlashCommand[] = [
      { name: "goal", description: "目标", source: "builtin", scope: "builtin" },
      { name: "stale", description: "旧自定义命令", source: "custom", scope: "user" },
    ];
    const refreshed = [
      projectCommand("ship"),
      userCommand({ name: "review", description: "用户命令" }),
      pluginCommand("loop"),
    ];

    // 刷新路径若丢掉 scope，重建条目会掉回 fallback 组，与 catalog 路径的分组不一致。
    expect(mergeSlashCommandsAfterCommandRefresh(current, refreshed)).toEqual([
      { name: "goal", description: "目标", source: "builtin", scope: "builtin" },
      {
        name: "ship",
        description: "",
        inputHint: "/ship",
        source: "custom",
        scope: "project",
      },
      {
        name: "review",
        description: "用户命令",
        inputHint: "/review",
        source: "custom",
        scope: "user",
      },
      {
        name: "loop",
        description: "插件命令",
        inputHint: "/loop",
        source: "custom",
        scope: "plugin",
      },
    ]);
  });
});

describe("buildInlineCustomCommandText", () => {
  it("面板选中：不带命令头，占位符原样保留", () => {
    const [command] = buildClientCustomCommandCatalog({
      localUserCommands: [
        userCommand({ name: "review", prompt: "审查 $ARGUMENTS。", skills: ["code-review"] }),
      ],
      workspaceCommands: [],
      workspaceIsRemote: false,
    });
    const text = command ? buildInlineCustomCommandText(command) : "";
    expect(text).toBe(
      [
        "Required skills: `code-review`.",
        "Before following the command body, call the Skill tool for `code-review`.",
        "",
        "审查 $ARGUMENTS。",
      ].join("\n"),
    );
  });
});

describe("expandTypedCustomCommand", () => {
  const catalog = buildClientCustomCommandCatalog({
    localUserCommands: [
      projectCommand("review", "审查 $ARGUMENTS。"),
      userCommand({ name: "deploy", prompt: "执行部署。" }),
    ],
    workspaceCommands: [],
    workspaceIsRemote: false,
  });

  it("手打 /名字 参数：展开并替换占位符，原文作为 displayText", () => {
    expect(expandTypedCustomCommand("/Review src/app", catalog)).toEqual({
      displayText: "/Review src/app",
      text: "审查 src/app。",
    });
  });

  it("正文没有占位符时追加 User arguments，与 Agent 侧一致", () => {
    expect(expandTypedCustomCommand("/deploy prod", catalog)).toEqual({
      displayText: "/deploy prod",
      text: "执行部署。\n\nUser arguments:\nprod",
    });
  });

  it("不在客户端目录里的命令不展开，交给现有逻辑", () => {
    expect(expandTypedCustomCommand("/goal 完成登录", catalog)).toBeNull();
    expect(expandTypedCustomCommand("/zcode-guide:help me", catalog)).toBeNull();
    expect(expandTypedCustomCommand("/unknown x", catalog)).toBeNull();
  });

  it("普通文本、已展开的正文、非整段命令的文本都不匹配", () => {
    expect(expandTypedCustomCommand("请看 /review", catalog)).toBeNull();
    expect(expandTypedCustomCommand("审查 src。", catalog)).toBeNull();
  });
});

describe("parseTypedSlashCommandInvocation", () => {
  it("只把整段正文识别为命令，名字归一化", () => {
    expect(parseTypedSlashCommandInvocation("  /Review src app  ")).toEqual({
      args: "src app",
      name: "review",
    });
    expect(parseTypedSlashCommandInvocation("/review")).toEqual({ args: "", name: "review" });
    expect(parseTypedSlashCommandInvocation("review src")).toBeNull();
  });
});

describe("customCommandCatalogKey", () => {
  it("身份优先，路径兜底", () => {
    expect(customCommandCatalogKey("/work", " remote:a:/work ")).toBe("remote:a:/work");
    expect(customCommandCatalogKey("/work", "  ")).toBe("/work");
  });
});
