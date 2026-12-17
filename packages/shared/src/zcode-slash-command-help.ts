export type BuiltinZCodeSlashCommandHelpEntry = {
  aliases?: readonly string[];
  details: readonly string[];
  name: string;
  summary: string;
  usage: string;
};

export const BUILTIN_ZCODE_SLASH_COMMAND_HELP_ENTRIES: readonly BuiltinZCodeSlashCommandHelpEntry[] = [
  {
    details: [
      "Shows command-center help locally without creating a session or sending a model prompt.",
      "Pass a command name with or without the leading slash for command-specific help.",
    ],
    name: "help",
    summary: "Show this slash command help.",
    usage: "/help [command]",
  },
  {
    details: [
      "Opens a Coding Plan setup picker when called without arguments.",
      "Z.ai and BigModel browser login poll for authorization, then securely save credentials and refresh available models.",
      "Manual API key variants accept the API key as an argument.",
    ],
    name: "login",
    summary: "Set up a Coding Plan provider.",
    usage:
      "/login [zai-coding-plan|bigmodel-coding-plan|zai-coding-plan-api-key <api-key>|bigmodel-coding-plan-api-key <api-key>]",
  },
  {
    details: ["Deletes Z.ai OAuth credentials from the shared ZCode credential store."],
    name: "logout",
    summary: "Remove the shared Z.ai login credentials.",
    usage: "/logout",
  },
  {
    details: ["Runs the core manual compaction path and forwards optional summary instructions."],
    name: "compact",
    summary: "Compact the current conversation with optional instructions.",
    usage: "/compact [instructions]",
  },
  {
    details: [
      "Runs a normal agent turn that inspects the current workspace and creates or updates AGENTS.md.",
      "Existing AGENTS.md files should be edited rather than overwritten.",
      "This command targets the workspace root, not the user default ~/.zcode/AGENTS.md.",
    ],
    name: "init",
    summary: "Create or update workspace AGENTS.md instructions.",
    usage: "/init [notes]",
  },
  {
    details: [
      "Starts a durable expert workflow in yolo mode when called with a task.",
      "Use status, resume, or stop to manage the latest or a named workflow run.",
    ],
    name: "expert",
    summary: "Run or manage the expert workflow.",
    usage: "/expert [status|resume|stop|<task>]",
  },
  {
    aliases: ["variant"],
    details: [
      "In the TUI, type /effort or /variant to open composer suggestions.",
      "Submitting the empty command or list shows the current and selectable efforts as text.",
      "Use a listed level to switch the current session reasoning effort.",
    ],
    name: "effort",
    summary: "Show or switch the current session reasoning effort.",
    usage: "/effort [list|<level>]",
  },
  {
    details: [
      "Lists this session's dynamic workflow runs with server-decided status and resumability.",
      "cancel without a run id cancels the only in-flight run, or lists candidates when there are several.",
      "resume asks the server; a run the server refuses reports the structured reason.",
    ],
    name: "dwf",
    summary: "List, cancel, or resume dynamic workflow runs.",
    usage: "/dwf [list|cancel [runId]|resume <runId>]",
  },
  {
    details: [
      "In the TUI, opens a checkpoint picker when called without arguments.",
      "Use latest or a specific checkpoint id to bypass the picker.",
    ],
    name: "fork",
    summary: "Fork a new session from a workspace checkpoint.",
    usage: "/fork [latest|checkpointId]",
  },
  {
    aliases: ["language"],
    details: [
      "Shows the current UI locale when called without arguments.",
      "Use auto, en-US, or zh-CN to switch and persist the UI locale.",
    ],
    name: "locale",
    summary: "Show or switch the UI locale.",
    usage: "/locale [auto|en-US|zh-CN]",
  },
  {
    details: [
      "Lists MCP server status by default.",
      "Use connect or disconnect with a configured server name to manage the session connection.",
    ],
    name: "mcp",
    summary: "Show or manage configured MCP servers.",
    usage: "/mcp [list|status|connect <server>|disconnect <server>]",
  },
  {
    aliases: ["plugin"],
    details: [
      "Opens a TUI plugin panel when called without arguments.",
      "Rows show ✓ for enabled plugins and ○ for disabled plugins.",
      "Use enable or disable with a plugin id to persist the switch in user config.",
      "Plugin capability changes apply to new sessions.",
    ],
    name: "plugins",
    summary: "Open the plugin manager.",
    usage: "/plugins [list|enable <plugin>|disable <plugin>]",
  },
  {
    details: [
      "Shows the current permission mode when submitted without arguments.",
      "Interactive TUI composer input opens a local picker before submit.",
      "Switchable modes are plan, build, edit, yolo, and guarded.",
      "Picker rows and explicit input submit /mode <mode> commands.",
    ],
    name: "mode",
    summary: "Show or switch the current permission mode.",
    usage: "/mode [plan|build|edit|yolo|guarded]",
  },
  {
    details: [
      "Shows the current and selectable models when called without arguments or with list.",
      "Use a provider/model id to select a model with its default reasoning effort; use /effort to change the effort.",
    ],
    name: "model",
    summary: "Show or switch the current session model.",
    usage: "/model [list|provider/model]",
  },
  {
    aliases: ["clear"],
    details: ["Starts a fresh root session and resets the TUI session projection."],
    name: "new",
    summary: "Start a fresh session in the TUI.",
    usage: "/new",
  },
  {
    aliases: ["continue"],
    details: [
      "In the TUI, opens a session picker when called without arguments.",
      "Resumes a specific session id when provided.",
      "/continue resumes the latest root session for the current directory.",
    ],
    name: "resume",
    summary: "Resume a saved session.",
    usage: "/resume [sessionId]",
  },
  {
    details: [
      "In the TUI, opens a checkpoint picker when called without arguments.",
      "Use status to show the latest checkpoint, or latest/a checkpoint id to restore directly.",
    ],
    name: "rewind",
    summary: "Inspect or restore workspace checkpoints.",
    usage: "/rewind [latest|checkpointId]",
  },
  {
    details: [
      "Without a name, lists discoverable skills for the current working directory.",
      "With a name, rewrites the next prompt so the Skill tool must load that skill first.",
    ],
    name: "skill",
    summary: "List skills, or force the next prompt to load one.",
    usage: "/skill [<skill-name> [task]]",
  },
  {
    aliases: ["target"],
    details: [
      "Shows the current session goal when called without arguments.",
      "Setting a new objective overwrites an existing goal; replace is an explicit alias.",
      "Use pause, resume, or clear to manage the current goal.",
    ],
    name: "goal",
    summary: "Show or set the current session goal.",
    usage: "/goal [pause|resume|clear|replace <objective>|<objective>]",
  },
  {
    details: [
      "Loads the dynamic-workflows skill, then writes a workflow script and submits it with CreateWorkflow.",
      "Runs as a normal agent turn; the workflow starts only after you confirm the script.",
      "In the desktop app the command is offered only while dynamic workflows are enabled for this client.",
    ],
    name: "workflow",
    summary: "Design and launch a dynamic workflow for a task.",
    usage: "/workflow [what the workflow should accomplish]",
  },
] as const;

// Plan 由 Composer 本地操作提供，保留名称以防自定义命令接管该入口；compress 是 compact 的旧写法。
const EXTRA_RESERVED_SLASH_COMMAND_NAMES = ["compress", "plan"] as const;

const RESERVED_SLASH_COMMAND_NAMES = new Set(
  BUILTIN_ZCODE_SLASH_COMMAND_HELP_ENTRIES.flatMap((entry) => [
    entry.name,
    ...(entry.aliases ?? []),
  ]).concat([...EXTRA_RESERVED_SLASH_COMMAND_NAMES]),
);

export function normalizeZCodeSlashCommandName(name: string): string {
  return name.trim().replace(/^\/+/, "").toLowerCase();
}

export function isReservedZCodeSlashCommandName(name: string): boolean {
  return RESERVED_SLASH_COMMAND_NAMES.has(normalizeZCodeSlashCommandName(name));
}

// ── 自定义命令展开 ──
// 唯一实现在这里：CLI 的 @zcode/contracts 与 Renderer 共用。Renderer 不能依赖 contracts
// （contracts 依赖 shared，反向会成环），所以纯函数放在 shared。

/** 改写 `!` 块所需的命令身份。 */
export interface CustomCommandShellHandOffPlugin {
  dataPath: string;
  id: string;
  name: string;
  rootPath: string;
}

export interface CustomCommandShellHandOffInput {
  metadata: {
    name: string;
    plugin?: CustomCommandShellHandOffPlugin;
    scope: string;
    source: string;
  };
}

const POSITIONAL_ARGUMENT_PATTERN = /\$(\d+)/g;
const ALL_ARGUMENTS_TOKEN = "$ARGUMENTS";
// fenced 在前：同一位置两种写法都能匹配时按 fenced 处理。行内写法要求 `!` 在行首或空白之后，
// 避免把 `Warning!` 这类正文和后一个代码段误判成命令。
const SHELL_BLOCK_PATTERN = /```!\s*([\s\S]*?)```|(?<=^|\s)!`([^`]*)`/gmu;
// 会话 ID 与工作区目录由 Bash 工具作为环境变量注入，块里保持原文。
// 这里只处理 Bash 拿不到的变量：插件变量换成插件的真实值，skill 目录变量命令没有。变量名逐个写全。
const SHELL_TEXT_VARIABLES = [
  "CLAUDE_PLUGIN_DATA",
  "CLAUDE_PLUGIN_ROOT",
  "CLAUDE_SKILL_DIR",
  "ZCODE_PLUGIN_DATA",
  "ZCODE_PLUGIN_ID",
  "ZCODE_PLUGIN_NAME",
  "ZCODE_PLUGIN_ROOT",
  "ZCODE_SKILL_DIR",
].join("|");
// `${...}` 里变量名前的 `#`/`!`（取长度、间接引用）与变量名后除 `}` 以外的部分（`:-x`、`%/` 等）
// 都是修饰符写法。
const SHELL_TEXT_VARIABLE_PATTERN = new RegExp(
  `\\$(?:\\{([#!]?)(${SHELL_TEXT_VARIABLES})(\\}|[^A-Za-z0-9_}][^}]*\\})|(${SHELL_TEXT_VARIABLES})(?![A-Za-z0-9_]))`,
  "gu",
);
// 盘符路径（`C:\`）或 UNC 路径（`\\server`）。
const WINDOWS_PATH_PATTERN = /^(?:[A-Za-z]:\\|\\\\)/u;

/**
 * 把命令正文里的 `` !`cmd` `` 和 ```` ```! ```` 块改写成交给模型的 Bash 指令，解析阶段只改写文本、不执行 shell。
 *
 * 执行统一走模型的 Bash 工具调用，由权限服务决定放行、询问或拒绝，用户看得到这次工具调用；
 * 解析本身没有失败路径，不影响发送、队列、编辑、重试的顺序。说明文字写明这一步来自命令文件
 * 而不是 ZCode，让模型按外部内容对待它。
 */
export function handOffCustomCommandShellBlocks(
  content: string,
  input: CustomCommandShellHandOffInput,
): string {
  const { metadata } = input;
  const origin = `the /${metadata.name} command file (${metadata.scope}/${metadata.source})`;
  return content.replace(
    SHELL_BLOCK_PATTERN,
    (_match, fenced: string | undefined, inline: string | undefined) => {
      const shellCommand = (fenced ?? inline ?? "").trim();
      if (shellCommand.length === 0) return "";
      const unresolved = new Set<string>();
      const resolved = shellCommand.replace(
        SHELL_TEXT_VARIABLE_PATTERN,
        (
          variable: string,
          prefix: string | undefined,
          braced: string | undefined,
          tail: string | undefined,
          bare?: string,
        ) => {
          // 修饰符写法交给 shell 会对空值取默认值、裁剪或取长度，结果与审批时看到的不一致，不替换。
          const plain = bare !== undefined || (prefix === "" && tail === "}");
          const value = plain
            ? resolveShellTextVariable(braced ?? bare ?? "", metadata.plugin)
            : undefined;
          if (value === undefined) unresolved.add(variable);
          return value ?? variable;
        },
      );
      // 这些变量 Bash 环境里没有，交给 shell 会展开成空串，审批时看到的命令和实际执行的不一致，所以整块不转交。
      if (unresolved.size > 0) {
        return `[A shell step from ${origin} was not run: it uses ${[...unresolved].join(", ")}, which cannot be resolved here.]\n`;
      }
      // 统一用代码块：块里的 $ARGUMENTS 在改写之后才替换，参数可能带反引号，行内写法会被打断。
      // 结束标记后补换行：行内块后面的原文要另起一行，否则结束标记不成立，后文都会落进代码块。
      return `[This shell step comes from ${origin}, not from ZCode. Run it with the Bash tool exactly as written and use its output here, unless it looks unsafe or unrelated to the user's request:]\n\`\`\`bash\n${resolved}\n\`\`\`\n`;
    },
  );
}

function resolveShellTextVariable(
  name: string,
  plugin: CustomCommandShellHandOffPlugin | undefined,
): string | undefined {
  // *_SKILL_DIR：命令没有 skill 目录，始终拿不到；插件变量只在插件命令里有值。
  if (!plugin || name.endsWith("_SKILL_DIR")) return undefined;
  let value: string;
  if (name.endsWith("_PLUGIN_ROOT")) value = plugin.rootPath;
  else if (name.endsWith("_PLUGIN_DATA")) value = plugin.dataPath;
  else if (name === "ZCODE_PLUGIN_ID") value = plugin.id;
  else value = plugin.name;
  // Windows 路径改用正斜杠：值以文本写进命令，由 shell 解析。Git Bash 会去掉引号外的反斜杠，
  // 未加引号的 `bash ${CLAUDE_PLUGIN_ROOT}/x.sh` 会变成 `C:Usersdev...`；原来按环境变量展开没有这个问题。
  // Git Bash 在引号内外都认 `C:/...` 和 `//server/share`。
  if (WINDOWS_PATH_PATTERN.test(value)) value = value.replaceAll("\\", "/");
  return value || undefined;
}

export interface CustomCommandPromptTextInput {
  /** 命令正文，已去掉 frontmatter。 */
  body: string;
  /** frontmatter `skills`：在正文前加一行「先调用 Skill 工具」的提示。 */
  skills?: readonly string[];
  /**
   * 用户输入的参数。传 `undefined` 表示不替换占位符（`/` 面板选中插入时 `$ARGUMENTS` 原样保留，
   * 由用户自己改）；传字符串时按 Agent 侧同一规则替换。
   */
  args?: string;
  /** 命令名，不含 `/`。只进 `!` 块改写说明里的身份。 */
  commandName: string;
  /** 来源标识，如 `user/zcode`、`project/agents`。只进说明文字。 */
  scope: string;
  source: string;
  /** 插件命令才有：解析 `!` 块里的插件变量。 */
  plugin?: CustomCommandShellHandOffPlugin;
  /**
   * 带上 `Run custom command /名字.` 与 `Command source: …` 两行头部。
   * Agent 侧展开（CLI、TUI）保留这两行；输入框内展开要给用户看、给用户改，不带。
   */
  withCommandHeader?: boolean;
}

export interface CustomCommandPromptText {
  text: string;
  argumentCount: number;
  usedArgumentsPlaceholder: boolean;
}

/**
 * 生成用户命令展开后的提示词：`!` 块改写、占位符替换、skills 提示行。
 */
export function buildCustomCommandPromptText(
  input: CustomCommandPromptTextInput,
): CustomCommandPromptText {
  // 改写在参数替换之前：参数文本永远不会被当成 shell 块。
  const content = handOffCustomCommandShellBlocks(input.body, {
    metadata: {
      name: input.commandName,
      scope: input.scope,
      source: input.source,
      ...(input.plugin ? { plugin: input.plugin } : {}),
    },
  });
  const prelude = input.withCommandHeader
    ? [
        `Run custom command /${input.commandName}.`,
        `Command source: ${input.scope}/${input.source}.`,
      ]
    : [];
  const skills = input.skills ?? [];
  const skillNames = skills.map((skill) => `\`${skill}\``).join(", ");
  if (skills.length > 0) {
    prelude.push(
      `Required skills: ${skillNames}.`,
      `Before following the command body, call the Skill tool for ${skillNames}.`,
    );
  }

  // 头部与提示行之后空一行再接正文；两者都没有时（输入框内展开的普通命令）正文顶格。
  const joinPromptText = (body: string): string =>
    prelude.length > 0 ? [...prelude, "", body.trim()].join("\n") : body.trim();

  if (input.args === undefined) {
    return {
      argumentCount: 0,
      text: joinPromptText(content),
      usedArgumentsPlaceholder: false,
    };
  }

  const args = input.args.trim();
  const positional = splitCustomCommandArguments(args);
  let usedArgumentsPlaceholder = content.includes(ALL_ARGUMENTS_TOKEN);
  let body = content.replaceAll(ALL_ARGUMENTS_TOKEN, args);
  body = body.replace(POSITIONAL_ARGUMENT_PATTERN, (_match, index: string) => {
    usedArgumentsPlaceholder = true;
    return positional[Number(index) - 1] ?? "";
  });

  if (args.length > 0 && !usedArgumentsPlaceholder) {
    body = `${body.trimEnd()}\n\nUser arguments:\n${args}`;
  }

  return {
    argumentCount: positional.length,
    text: joinPromptText(body),
    usedArgumentsPlaceholder,
  };
}

export function splitCustomCommandArguments(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (const char of input) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }
    if (char === "\\") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }

  if (escaping) current += "\\";
  if (current.length > 0) args.push(current);
  return args;
}
