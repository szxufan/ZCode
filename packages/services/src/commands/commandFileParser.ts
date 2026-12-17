import type { CommandConfig } from "@zcode/shared";

export type CommandFileFormat = "markdown";

interface ParsedCommandFile {
  name: string;
  prompt: string;
  content: string;
  filePath: string;
  description?: string;
  argumentHint?: string;
  /** frontmatter `skills`。 */
  skills: string[];
  /** frontmatter `disable-noninteractive`。 */
  disableNonInteractive: boolean;
}

interface MarkdownCommandParts {
  frontmatterLines: string[];
  contentLines: string[];
}

function getCrossPlatformBasename(filePath: string): string {
  return filePath.split(/[\\/]+/).pop() ?? "";
}

function splitMarkdownCommandContent(content: string): MarkdownCommandParts {
  const lines = content.split("\n");
  const frontmatterStart = lines.findIndex((line) => line.trim() === "---");
  const frontmatterEnd = lines.findIndex(
    (line, index) => index > frontmatterStart && line.trim() === "---",
  );

  if (frontmatterStart === -1 || frontmatterEnd === -1) {
    return { frontmatterLines: [], contentLines: lines };
  }

  return {
    frontmatterLines: lines.slice(frontmatterStart + 1, frontmatterEnd),
    contentLines: lines.slice(frontmatterEnd + 1),
  };
}

function readFrontmatterKey(line: string): string | undefined {
  if (line.startsWith(" ") || line.startsWith("\t")) {
    return undefined;
  }
  const match = /^([A-Za-z0-9_-]+)\s*:/.exec(line.trim());
  return match?.[1]?.toLowerCase();
}

function readFrontmatterMultilineValue(
  lines: readonly string[],
  targetKey: string,
): string | undefined {
  const collected: string[] = [];
  let collecting = false;

  for (const line of lines) {
    const key = readFrontmatterKey(line);
    if (key) {
      if (collecting) {
        break;
      }
      if (key === targetKey) {
        collecting = true;
        const value = line.split(":").slice(1).join(":").trim();
        if (value) {
          collected.push(value);
        }
      }
      continue;
    }

    if (collecting && (line.startsWith(" ") || line.startsWith("\t"))) {
      collected.push(line.trim());
    }
  }

  const value = collected.join(" ").trim();
  return value || undefined;
}

/**
 * 列表型 frontmatter 值：兼容 `a, b`、`[a, b]` 和每行一个 `- a` 三种写法。
 * 与 CLI 运行时（adapters/commands 的 parseList）口径一致：只做逗号与短横线切分，不解析嵌套结构。
 */
function readFrontmatterListValue(lines: readonly string[], targetKey: string): string[] {
  const scalar = readFrontmatterMultilineValue(lines, targetKey);
  if (!scalar) {
    return [];
  }
  return scalar
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .flatMap((item) => item.split(/\s+-\s+|\s+-$/))
    .map((item) => item.replace(/^-\s*/, "").trim())
    .filter(Boolean);
}

function readFrontmatterBooleanValue(lines: readonly string[], targetKey: string): boolean {
  const scalar = readFrontmatterMultilineValue(lines, targetKey)?.toLowerCase();
  return scalar === "true" || scalar === "yes";
}

function preserveFrontmatterLines(
  existingContent: string | undefined,
  replacedKeys: ReadonlySet<string>,
): string[] {
  const preserved: string[] = [];
  let skipUntilNextKey = false;

  for (const line of splitMarkdownCommandContent(existingContent ?? "").frontmatterLines) {
    const key = readFrontmatterKey(line);
    if (key) {
      skipUntilNextKey = replacedKeys.has(key);
    }
    if (!skipUntilNextKey) {
      preserved.push(line);
    }
  }

  return preserved;
}

function parseMarkdownCommandFile(content: string, filePath: string): ParsedCommandFile | null {
  const { frontmatterLines, contentLines } = splitMarkdownCommandContent(content);
  const fileName = getCrossPlatformBasename(filePath);
  const name = `/${fileName.replace(/\.md$/i, "")}`;
  const prompt = contentLines.join("\n").trim();

  if (!name) {
    return null;
  }

  return {
    name,
    prompt,
    content: contentLines.join("\n"),
    filePath,
    description: readFrontmatterMultilineValue(frontmatterLines, "description"),
    argumentHint: readFrontmatterMultilineValue(frontmatterLines, "argument-hint"),
    skills: readFrontmatterListValue(frontmatterLines, "skills"),
    disableNonInteractive: readFrontmatterBooleanValue(frontmatterLines, "disable-noninteractive"),
  };
}

function generateMarkdownCommandFileContent(
  config: CommandConfig,
  existingContent?: string,
): string {
  const replacedKeys = new Set<string>(["description", "argument-hint"]);
  const frontmatterLines = preserveFrontmatterLines(existingContent, replacedKeys);

  if (config.description?.trim()) {
    frontmatterLines.push(`description: ${config.description.trim()}`);
  }
  if (config.argumentHint?.trim()) {
    frontmatterLines.push(`argument-hint: ${config.argumentHint.trim()}`);
  }

  if (frontmatterLines.length === 0) {
    return config.prompt;
  }

  return `---
${frontmatterLines.join("\n")}
---

${config.prompt}`;
}

export class CommandFileParser {
  static parseCommandFile(
    content: string,
    filePath: string,
    _format: CommandFileFormat = "markdown",
  ): ParsedCommandFile | null {
    try {
      return parseMarkdownCommandFile(content, filePath);
    } catch {
      return null;
    }
  }

  static generateCommandFileContent(
    config: CommandConfig,
    _format: CommandFileFormat = "markdown",
    existingContent?: string,
  ): string {
    return generateMarkdownCommandFileContent(config, existingContent);
  }
}
