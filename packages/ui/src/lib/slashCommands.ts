import {
  buildCustomCommandPromptText,
  isReservedZCodeSlashCommandName,
  normalizeZCodeSlashCommandName,
  type UserCommand,
  type ZCodeSlashCommand,
} from "@zcode/shared";

const WHITESPACE_RE = /\s/;

/**
 * App 本地命令的命令名（`/plan`、`/reload`、`/side`、`/btw`）。同名用户命令不进客户端目录：
 * 这些入口是本地操作，不能被提示词展开接管。
 */
const APP_LOCAL_SLASH_COMMAND_NAMES: ReadonlySet<string> = new Set([
  "plan",
  "reload",
  "side",
  "btw",
]);

/**
 * 客户端可展开的用户命令：`commandsService.list()` 结果里展开所需的全部材料。
 * docs/specs/composer-custom-command-inline-expansion.md
 */
export interface ClientCustomCommand {
  /** 归一化命令名：小写、不带 `/`，如 `git/commit`。目录内按它查找。 */
  name: string;
  /** 展示名：保留大小写、不带 `/`。 */
  displayName: string;
  description: string;
  argumentHint?: string;
  /** 命令正文，已去掉 frontmatter。 */
  body: string;
  skills: string[];
  /** 来源标识，如 `user/zcode`、`project/agents`。只进 `!` 块改写说明。 */
  scope: "user" | "project";
  source: string;
}

/** 客户端命令目录按 workspace 身份分桶，键规则与其它 workspace 状态一致。 */
export function customCommandCatalogKey(
  workspacePath: string,
  workspaceIdentity?: string | null,
): string {
  return workspaceIdentity?.trim() || workspacePath;
}

function toClientCustomCommand(command: UserCommand): ClientCustomCommand {
  return {
    name: normalizeZCodeSlashCommandName(command.name),
    displayName: command.name.replace(/^\/+/, ""),
    description: command.description ?? "",
    ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
    body: command.prompt,
    skills: command.skills ?? [],
    scope: command.scope === "project" ? "project" : "user",
    source: command.location?.source ?? "zcode",
  };
}

function isExpandableCustomCommand(command: UserCommand): boolean {
  const name = normalizeZCodeSlashCommandName(command.name);
  return (
    name.length > 0 &&
    command.enabled &&
    !command.disableNonInteractive &&
    !isReservedZCodeSlashCommandName(name) &&
    !APP_LOCAL_SLASH_COMMAND_NAMES.has(name)
  );
}

/**
 * 合并客户端目录。优先级：项目级 > 本机用户级 > 远端用户级；本地 workspace 的两个用户级来源相同。
 * 被禁用、保留名、App 本地命令同名、`disable-noninteractive` 的命令不进目录。
 */
export function buildClientCustomCommandCatalog(input: {
  localUserCommands: readonly UserCommand[];
  workspaceCommands: readonly UserCommand[];
  workspaceIsRemote: boolean;
}): ClientCustomCommand[] {
  const projectCommands = input.workspaceCommands.filter(
    (command): command is UserCommand => command.source === "user" && command.scope === "project",
  );
  const remoteUserCommands = input.workspaceIsRemote
    ? input.workspaceCommands.filter(
        (command): command is UserCommand =>
          command.source === "user" && command.scope === "global",
      )
    : [];
  const selected = new Map<string, ClientCustomCommand>();
  for (const command of [...projectCommands, ...input.localUserCommands, ...remoteUserCommands]) {
    if (command.source !== "user" || !isExpandableCustomCommand(command)) continue;
    const entry = toClientCustomCommand(command);
    if (!selected.has(entry.name)) selected.set(entry.name, entry);
  }
  return [...selected.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export function clientCustomCommandToSlashCommand(command: ClientCustomCommand): ZCodeSlashCommand {
  return {
    name: command.displayName,
    description: command.description,
    inputHint: `/${command.displayName}${command.argumentHint ? ` ${command.argumentHint}` : ""}`,
    source: "custom",
    // `/` 面板按「项目级 → 用户全局 → 插件 → 内置」分组展示（docs/specs/slash-panel-scope-grouping.md）。
    scope: command.scope,
  };
}

/**
 * `/` 面板的命令目录：Agent 广播目录（内置命令、插件命令）加上客户端目录，同名时客户端条目原位覆盖。
 * 只在读取时合并，不回写任何一端。
 */
export function mergeSlashCommandCatalog(
  agentCommands: readonly ZCodeSlashCommand[],
  clientCommands: readonly ClientCustomCommand[],
): ZCodeSlashCommand[] {
  if (clientCommands.length === 0) return [...agentCommands];
  const byName = new Map(clientCommands.map((command) => [command.name, command]));
  const merged = agentCommands.map((command) => {
    const replacement = byName.get(normalizeZCodeSlashCommandName(command.name));
    if (!replacement) return command;
    byName.delete(replacement.name);
    return clientCustomCommandToSlashCommand(replacement);
  });
  const appended = [...byName.values()]
    .sort((left, right) => left.displayName.localeCompare(right.displayName))
    .map(clientCustomCommandToSlashCommand);
  return appended.length > 0 ? [...merged, ...appended] : merged;
}

/** 面板选中时插入的文本：不替换占位符，`$ARGUMENTS`、`$1` 原样留给用户改。 */
export function buildInlineCustomCommandText(command: ClientCustomCommand): string {
  return buildCustomCommandPromptText({
    body: command.body,
    commandName: command.displayName,
    scope: command.scope,
    skills: command.skills,
    source: command.source,
  }).text;
}

const TYPED_COMMAND_INVOCATION_PATTERN = /^\/([^\s]+)(?:\s+([\s\S]*))?$/;

/** 与 Agent 侧解析手打命令用的是同一个正则：整段正文是「/名字 参数」。 */
export function parseTypedSlashCommandInvocation(
  text: string,
): { args: string; name: string } | null {
  const match = TYPED_COMMAND_INVOCATION_PATTERN.exec(text.trim());
  if (!match?.[1]) {
    return null;
  }
  return {
    args: match[2]?.trim() ?? "",
    name: normalizeZCodeSlashCommandName(match[1]),
  };
}

/**
 * 手打 `/名字 参数` 发送前的展开。命中客户端目录时返回展开文本与原文，否则返回 null 走现有逻辑。
 * 这条路径按 Agent 侧同一规则用参数替换占位符。
 */
export function expandTypedCustomCommand(
  text: string,
  catalog: readonly ClientCustomCommand[],
): { displayText: string; text: string } | null {
  const invocation = parseTypedSlashCommandInvocation(text);
  if (!invocation) {
    return null;
  }
  const command = catalog.find((item) => item.name === invocation.name);
  if (!command) {
    return null;
  }
  return {
    displayText: text,
    text: buildCustomCommandPromptText({
      args: invocation.args,
      body: command.body,
      commandName: command.displayName,
      scope: command.scope,
      skills: command.skills,
      source: command.source,
    }).text,
  };
}

function scoreFuzzyMatch(text: string, query: string): number | null {
  const normalizedText = text.toLowerCase();
  const normalizedQuery = query.trim().toLowerCase();

  if (normalizedQuery.length === 0) {
    return 0;
  }

  if (normalizedText.startsWith(normalizedQuery)) {
    return normalizedText.length - normalizedQuery.length;
  }

  const substringIndex = normalizedText.indexOf(normalizedQuery);
  if (substringIndex !== -1) {
    return 100 + substringIndex;
  }

  let score = 200;
  let searchStart = 0;

  for (const char of normalizedQuery) {
    const foundIndex = normalizedText.indexOf(char, searchStart);
    if (foundIndex === -1) {
      return null;
    }

    score += foundIndex - searchStart;
    searchStart = foundIndex + 1;
  }

  return score + (normalizedText.length - normalizedQuery.length);
}

export function extractActiveSlashQuery(textBeforeCursor: string): string | null {
  const lineStart = textBeforeCursor.lastIndexOf("\n") + 1;
  const lineText = textBeforeCursor.slice(lineStart);

  if (!lineText.startsWith("/")) {
    return null;
  }

  const query = lineText.slice(1);
  if (WHITESPACE_RE.test(query)) {
    return null;
  }

  return query;
}

export function filterSlashCommands(
  commands: ZCodeSlashCommand[],
  query: string | null,
): ZCodeSlashCommand[] {
  if (query === null) {
    return [];
  }

  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0) {
    return commands;
  }

  return commands
    .map((command) => {
      const nameScore = scoreFuzzyMatch(command.name, normalizedQuery);
      const descriptionScore = scoreFuzzyMatch(command.description, normalizedQuery);
      const hintScore = scoreFuzzyMatch(command.inputHint ?? "", normalizedQuery);
      const bestScore = Math.min(
        nameScore ?? Number.POSITIVE_INFINITY,
        descriptionScore !== null ? descriptionScore + 300 : Number.POSITIVE_INFINITY,
        hintScore !== null ? hintScore + 500 : Number.POSITIVE_INFINITY,
      );

      if (!Number.isFinite(bestScore)) {
        return null;
      }

      return { command, score: bestScore };
    })
    .filter((item): item is { command: ZCodeSlashCommand; score: number } => item !== null)
    .sort((left, right) => {
      if (left.score !== right.score) {
        return left.score - right.score;
      }

      if (left.command.name.length !== right.command.name.length) {
        return left.command.name.length - right.command.name.length;
      }

      return left.command.name.localeCompare(right.command.name);
    })
    .map((item) => item.command);
}

interface SlashCommandReplacement {
  cursorOffset: number;
  text: string;
}

export function replaceActiveSlashCommand(
  textBeforeCursor: string,
  textAfterCursor: string,
  commandName: string,
): SlashCommandReplacement | null {
  const query = extractActiveSlashQuery(textBeforeCursor);
  if (query === null) {
    return null;
  }

  const lineStart = textBeforeCursor.lastIndexOf("\n") + 1;
  const suffixBoundary = textAfterCursor.search(WHITESPACE_RE);
  const trailingText = suffixBoundary === -1 ? "" : textAfterCursor.slice(suffixBoundary);
  const text = `${textBeforeCursor.slice(0, lineStart)}/${commandName} ${trailingText}`;
  const cursorOffset = lineStart + commandName.length + 2;

  return {
    cursorOffset,
    text,
  };
}
