// ============================================================
// Read File State Helpers
// ============================================================

import { createHash } from "node:crypto";
import { basename, extname } from "node:path";
import { platform as currentPlatform } from "node:process";

import { memoryFileRelativePath } from "../memory/memory-file-path.js";
import { normalizeToolPathForComparison } from "./path-normalization.js";
import type { ReadFileStateEntry, ReadFileStateMap } from "./types.js";

type ReadFileStatePlatform = NodeJS.Platform;

export function createReadFileStatePathKey(
  filePath: string,
  platform: ReadFileStatePlatform = currentPlatform,
): string {
  return normalizeToolPathForComparison(filePath, platform);
}

/**
 * 每个文件一条：Read、Write、Edit 和工作流草稿覆盖同一文件的旧记录；Bash 回填和 Recall 注入
 * 只在这个文件还没有记录时补一条。先删再写，Map 的遍历顺序即最近写入顺序。
 *
 * 修复原因：按 path+offset+limit 存多条时，查找"最新视图"只能遍历整张表；冷恢复又按另一套
 * 规则挑选，同一段历史在重启前后得到不同的去重结果。
 */
export function setReadFileStateEntry(
  readFileState: ReadFileStateMap,
  entry: ReadFileStateEntry,
  platform: ReadFileStatePlatform = currentPlatform,
): void {
  const key = createReadFileStatePathKey(entry.path, platform);
  readFileState.delete(key);
  readFileState.set(key, entry);
}

/** 工具输入的原始写法；和规范化后的路径相同时不记录。 */
export function requestedPathField(
  requestedPath: string | undefined,
  path: string,
): Pick<ReadFileStateEntry, "requestedPath"> {
  return requestedPath === undefined || requestedPath === path ? {} : { requestedPath };
}

export function findLatestReadFileState(
  readFileState: ReadFileStateMap | undefined,
  filePath: string,
  platform: ReadFileStatePlatform = currentPlatform,
): ReadFileStateEntry | undefined {
  return readFileState?.get(createReadFileStatePathKey(filePath, platform));
}

export function normalizeReadFileStateMtimeMs(mtimeMs: number | undefined): number | undefined {
  if (mtimeMs === undefined) return undefined;
  return Math.floor(mtimeMs);
}

/**
 * 读取状态快照里的正文哈希：sha256，小写 hex。按 UTF-16LE 编码计算，即 JS 字符串的码元原样参与哈希，
 * 哈希相同与字符串相同等价。不用 UTF-8：它把孤立代理字符都换成 U+FFFD，只差一个孤立代理字符的
 * 两份正文会得到相同哈希，与原来比较正文的结果不同。
 */
export function hashReadFileStateContent(content: string): string {
  return createHash("sha256").update(content, "utf16le").digest("hex");
}

/**
 * 读取状态记录的正文是否与当前内容相同（写前 stale 校验在 mtime 前进时用）。
 * 带正文的记录比较正文；冷恢复或 rewind 从新快照重建的记录只有 contentSha256，比较当前内容的哈希，
 * 结果相同。
 */
export function readFileStateContentMatches(entry: ReadFileStateEntry, content: string): boolean {
  if (entry.content !== undefined) return entry.content === content;
  return entry.contentSha256 === hashReadFileStateContent(content);
}

// ============================================================
// 非代码文件免读豁免
// ============================================================

// 为什么豁免：文档和配置文件没有代码语义，模型盲写不会产生“改了却不知道改在哪”的编译/运行风险；
// 仍要求先 Read 只会让模型为一个 .md 或 .gitignore 多跑一次无意义调用。代码文件继续保留门禁，
// 因为盲写大段源码最容易静默覆盖他人改动。写入成功后调用方会回传写入结果供模型自查。
const EXEMPT_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".mdx",
  ".rst",
  ".adoc",
  ".asciidoc",
  ".org",
  ".txt",
  ".csv",
  ".tsv",
  ".json",
  ".jsonc",
  ".json5",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".properties",
]);

const EXEMPT_FILE_NAMES = new Set([
  "readme",
  "license",
  "copying",
  "notice",
  "authors",
  "changelog",
  "contributing",
]);

const EXEMPT_DOTFILES = new Set([
  ".gitignore",
  ".gitattributes",
  ".gitmodules",
  ".gitkeep",
  ".editorconfig",
  ".npmignore",
  ".npmrc",
  ".nvmrc",
  ".yarnrc",
  ".prettierrc",
  ".prettierignore",
  ".eslintrc",
  ".eslintignore",
  ".babelrc",
  ".stylelintrc",
  ".dockerignore",
]);

// 锁文件扩展名虽然是 JSON/YAML，但内容由包管理器生成；盲写会破坏依赖解析，保持“先读”。
const DENIED_FILE_NAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "gemfile.lock",
  "poetry.lock",
  "uv.lock",
  "composer.lock",
]);

// MEMORY.md 是模型维护的记忆索引，截断注入时只看到部分条目；盲写会丢掉没看到的内容，
// 所以 memoryRoot 下的文件和 MEMORY.md 都不豁免（02-write.md 的既有约束）。
const MEMORY_INDEX_FILE_NAME = "memory.md";

export function isReadStateExemptPath(filePath: string, memoryRoot?: string): boolean {
  const fileName = basename(filePath);
  const lowerName = fileName.toLowerCase();

  if (DENIED_FILE_NAMES.has(lowerName) || lowerName === MEMORY_INDEX_FILE_NAME) return false;
  if (memoryRoot && memoryFileRelativePath(memoryRoot, filePath) !== undefined) return false;

  if (EXEMPT_DOTFILES.has(lowerName)) return true;
  if (lowerName === ".env" || lowerName.startsWith(".env.")) return true;
  if (EXEMPT_FILE_NAMES.has(lowerName)) return true;

  return EXEMPT_EXTENSIONS.has(extname(lowerName));
}

/**
 * 本次写入是否会走“非代码文件免读”豁免：豁免路径 + 当前没有完整视图。
 * 有完整读取记录时仍走原有的读后写入规则（同一份 view 可直接写），行为不变。
 */
export function isReadGateBypassed(
  readFileState: ReadFileStateMap | undefined,
  filePath: string,
  readStateExempt: boolean,
): boolean {
  if (!readStateExempt) return false;
  const lastRead = findLatestReadFileState(readFileState, filePath);
  return !lastRead || lastRead.isPartialView;
}
